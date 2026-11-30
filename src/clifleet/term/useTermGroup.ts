/**
 * useTermGroup —— 一组终端会话的管理引擎。
 *
 * 一个 group = 一个 host 容器里多个 xterm 标签，每个标签一个独立 PTY 会话。
 * 工作台每个项目的终端面板（TermPanel）持有自己的 group，互不污染。
 * 切标签/隐藏 group 只切 display，不杀 PTY（长跑进程续命）。
 *
 * 资源与体验策略：
 * - 单活跃 WebGL 租借：全应用任意时刻最多 1 个可见激活终端持有 WebglAddon，
 *   切走即 dispose，杜绝多项目/多标签轮切触发 WebGL contextlost。
 * - 终端四小件：OSC 窗口标题、PTY 退出态与一键重开、终端内搜索（SearchAddon）、可点链接（WebLinksAddon）。
 * - 偏好走 Rust `prefs.json`（不写 localStorage），便携模式宿主机零残留。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, Channel } from "@tauri-apps/api/core";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { HOST_OS, termKeyAction } from "./keymap";
import { normDir } from "../types";
import { getPrefs, subscribePrefs, updatePrefs } from "../prefs";

export const TERM_THEME = {
  background: "#0d0d0f",
  foreground: "#f7f8f8",
  cursor: "#5e6ad2",
  cursorAccent: "#0d0d0f",
  selectionBackground: "rgba(255,255,255,0.10)",
  black: "#1b1b1f",
  brightBlack: "#6b7280",
  white: "#e3e4e6",
  brightWhite: "#f7f8f8",
};

const SEARCH_DECORATIONS = {
  matchBackground: "#3b3f66",
  matchBorder: "#5e6ad2",
  matchOverviewRuler: "#5e6ad2",
  activeMatchBackground: "#5e6ad2",
  activeMatchBorder: "#a5b4fc",
  activeMatchColorOverviewRuler: "#a5b4fc",
};

// 软重置序列 —— 把终端各种「上报/屏幕」私有模式打回默认。专治 claude/codex 等 TUI 崩溃/被杀后
// 没机会清理留下的卡死状态:鼠标坐标乱码、备用屏花屏、括号粘贴异常、光标消失、方向键错乱。
// 只写进 xterm 的解析流（重置模拟器自身状态），不碰 PTY/shell，也不清空回滚历史 → 零副作用。
const SOFT_RESET_SEQ =
  "\x1b[!p" + // DECSTR 软复位:光标键(DECCKM)/原点/插入/滚动区/SGR 等一把回默认
  "\x1b[?7h" + // 自动换行开(默认;以防 TUI 关了它崩溃没恢复)
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l" + // 各种鼠标上报关(DECSTR 不管)
  "\x1b[?1004l" + // 焦点上报关(和 onData 出口的吞噬双保险)
  "\x1b[?2004l" + // 括号粘贴关
  "\x1b[?1049l" + // 退出备用屏 → 回主缓冲(治花屏)
  "\x1b[?25h"; // 显示光标(TUI 崩溃常把光标藏了)

/** 标签栏渲染用的轻量信息（不含 xterm 实例）。 */
export type TabInfo = {
  key: number;
  title: string;
  unread: boolean;
  bell: boolean;
  exited: boolean;
  exitCode: number | null;
};

export type SearchMatch = { index: number; count: number };

export type FindOptions = {
  dir: "next" | "prev";
  caseSensitive: boolean;
  regex: boolean;
  incremental?: boolean;
};

type TermSession = {
  key: number;
  defaultTitle: string;
  title: string;
  term: XTerm;
  fit: FitAddon;
  search: SearchAddon;
  sessionId: string | null; // 后端 PTY id（懒启动后填；退出后清回 null）
  starting: Promise<string | null> | null; // 并发启动去重锁
  el: HTMLDivElement; // 该终端容器（一直存在，靠 display 切换）
  disposed: boolean; // 已关闭标记：异步回调回来前若已关，跳过别写已 dispose 的 xterm
  lastCols: number; // 上次发给后端 PTY 的 cols/rows —— 尺寸没真变就不再发，杜绝无谓 SIGWINCH 重绘
  lastRows: number;
  unread: boolean; // 后台标签有新输出（未读点）
  bell: boolean; // 后台标签响铃（红点，优先级高于 unread）
  exited: boolean; // PTY 进程已自主退出（shell exit）
  exitCode: number | null;
};

// ============================================================
// 全局单活跃 WebGL 租借（跨所有项目/标签，全应用活跃 context ≤ 1）
// ============================================================

let webglOwner: { session: TermSession; addon: WebglAddon } | null = null;

function releaseWebgl(target?: TermSession) {
  if (!webglOwner) return;
  if (target && webglOwner.session !== target) return;
  const { addon } = webglOwner;
  webglOwner = null;
  try {
    addon.dispose();
  } catch {
    /* ignore */
  }
}

function acquireWebgl(s: TermSession) {
  if (s.disposed) return;
  if (webglOwner?.session === s) return;
  releaseWebgl();
  try {
    const addon = new WebglAddon();
    const entry = { session: s, addon };
    addon.onContextLoss(() => {
      if (webglOwner === entry) webglOwner = null;
      try {
        addon.dispose();
      } catch {
        /* ignore */
      }
    });
    s.term.loadAddon(addon);
    webglOwner = entry;
  } catch {
    /* 不支持 WebGL（极少数环境）→ 自动使用 DOM 渲染，不影响功能 */
  }
}

/** 清理 OSC 标题里的控制字符并裁剪长度，防止异常转义序列撑爆标签栏。 */
function cleanOscTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, "").trim();
  return cleaned ? cleaned.slice(0, 80) : fallback;
}

function toTabInfo(s: TermSession): TabInfo {
  return {
    key: s.key,
    title: s.title,
    unread: s.unread,
    bell: s.bell,
    exited: s.exited,
    exitCode: s.exitCode,
  };
}

/** 删除某项目的恢复记录（用户手动关掉最后一个标签时调用）。 */
function removeTabRecord(dirKey: string) {
  if (!(dirKey in getPrefs().term_tabs)) return;
  updatePrefs((draft) => {
    delete draft.term_tabs[dirKey];
  });
}

export type TermGroup = {
  /** 宿主容器 ref —— 调用方挂到面板的终端区 */
  hostRef: React.RefObject<HTMLDivElement | null>;
  tabs: TabInfo[];
  activeKey: number | null;
  setActiveKey: (k: number) => void;
  newTerm: () => TermSession | undefined;
  closeTerm: (key: number) => void;
  /** 原地重开已退出的终端标签（保留位置与回滚历史） */
  restartTerm: (key: number) => void;
  /** 在当前激活终端（没有则新建，已退出则自动重开）跑一条命令 */
  runInActive: (cmd: string) => void;
  /** 往当前激活终端写入原始文本（不回车）——拖放落路径用，光标停在文本后，用户可继续打字 */
  pasteToActive: (text: string) => void;
  /** 当前终端字号 */
  fontSize: number;
  /** 调字号（delta 正负）：应用到本 group 所有终端 + 存盘 */
  bumpFontSize: (delta: number) => void;
  /** 软重置当前终端：清掉 TUI 崩溃残留的卡死模式（鼠标乱码/花屏/光标消失等），不清屏不碰 shell */
  resetActive: () => void;
  /** 把焦点还给当前激活终端（关闭搜索框等场景用） */
  focusActive: () => void;
  /** 当前激活终端的搜索命中统计 */
  searchMatch: SearchMatch;
  /** 在当前激活终端中查找 */
  findInActive: (query: string, opts: FindOptions) => boolean;
  /** 清空当前激活终端的搜索高亮 */
  clearSearchInActive: () => void;
};

/**
 * @param open group 是否可见（项目激活）。用于 fit、WebGL 租借与懒建首个终端。
 * @param cwd  终端工作目录（项目文件夹）；undefined → 后端回落 home。
 */
export function useTermGroup(opts: { open: boolean; cwd?: string }): TermGroup {
  const { open, cwd } = opts;
  const hostRef = useRef<HTMLDivElement>(null);
  const sessionsRef = useRef<TermSession[]>([]);
  const seqRef = useRef(0); // 实例内序号，不共用模块全局
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  // 当前 group 是否可见（onData/onBell 高频回调里要同步判断，不能等重渲染）
  const openRef = useRef(open);
  openRef.current = open;
  // 恢复完成前的半成品状态不写盘；恢复完成后置 true
  const restoredRef = useRef(false);
  // 上一次的 open，用于识别 false→true（重新可见时清掉当前标签的未读）
  const prevOpenRef = useRef(open);
  // 终端字号（默认 14；全局共享，落盘 prefs.json，所有终端统一）
  const initialFont = getPrefs().term_font_size ?? 14;
  const fontSizeRef = useRef(initialFont);
  const [fontSize, setFontSizeState] = useState(initialFont);
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeKey, setActiveKeyState] = useState<number | null>(null);
  const activeKeyRef = useRef<number | null>(null);
  activeKeyRef.current = activeKey;
  const [searchMatch, setSearchMatch] = useState<SearchMatch>({ index: -1, count: 0 });

  const syncTab = useCallback((s: TermSession) => {
    setTabs((t) => t.map((x) => (x.key === s.key ? toTabInfo(s) : x)));
  }, []);

  // 标记某会话未读 / 响铃。只在 false→true 时 setTabs：PTY 输出可能每秒几十次，
  // 每次都 setState 会把 React 打爆。
  const markUnread = useCallback(
    (s: TermSession, bell = false) => {
      let changed = false;
      if (!s.unread) {
        s.unread = true;
        changed = true;
      }
      if (bell && !s.bell) {
        s.bell = true;
        changed = true;
      }
      if (changed) syncTab(s);
    },
    [syncTab],
  );

  // 清除一批会话的未读/响铃（点标签、group 重新可见、恢复完成后统一清）。
  const clearUnread = useCallback((keys: number[]) => {
    if (!keys.length) return;
    const set = new Set(keys);
    let changed = false;
    for (const s of sessionsRef.current) {
      if (!set.has(s.key)) continue;
      if (s.unread || s.bell) {
        s.unread = false;
        s.bell = false;
        changed = true;
      }
    }
    if (changed) {
      setTabs((t) =>
        t.map((x) => (set.has(x.key) ? { ...x, unread: false, bell: false } : x)),
      );
    }
  }, []);

  // 用户主动点标签切终端：切过去 + 给焦点（被动重渲染走 setActiveKeyState 不会到这）
  const setActiveKey = useCallback(
    (k: number) => {
      const prev = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
      if (prev && prev.key !== k) {
        try {
          prev.search.clearDecorations();
        } catch {
          /* ignore */
        }
        setSearchMatch({ index: -1, count: 0 });
      }
      setActiveKeyState(k);
      clearUnread([k]); // 用户看到了，清未读/响铃
      // 切到的终端立即拿焦点（用户意图明确）；下一帧等 display 切完再 focus
      requestAnimationFrame(() => {
        sessionsRef.current.find((x) => x.key === k)?.term.focus();
      });
    },
    [clearUnread],
  );

  // 统一防抖 fit：activeKey 切换 / 容器尺寸变化 / open 切换都走这一个入口，
  // 用 rAF 合并同一帧内的多次触发 —— 杜绝「三处各自 setTimeout fit 叠加重算」的抖动。
  const rafRef = useRef<number | null>(null);
  const fitActive = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
      if (!s || s.disposed) return;
      try {
        // 先算目标尺寸；和当前 term 尺寸一致就整个跳过 —— 不 fit、不 resize。
        const dims = s.fit.proposeDimensions();
        if (!dims) return;
        if (dims.cols === s.term.cols && dims.rows === s.term.rows) return;
        s.fit.fit();
        if (s.sessionId && (s.term.cols !== s.lastCols || s.term.rows !== s.lastRows)) {
          s.lastCols = s.term.cols;
          s.lastRows = s.term.rows;
          invoke("term_resize", { sessionId: s.sessionId, cols: s.term.cols, rows: s.term.rows }).catch(() => {});
        }
      } catch {
        /* ignore */
      }
    });
  }, []);

  // 订阅其他项目面板的字号变化，保持全应用终端字号即时一致
  useEffect(() => {
    return subscribePrefs((p) => {
      const next = p.term_font_size;
      if (typeof next !== "number" || next === fontSizeRef.current) return;
      fontSizeRef.current = next;
      setFontSizeState(next);
      for (const s of sessionsRef.current) {
        s.term.options.fontSize = next;
        s.lastCols = -1;
      }
      if (openRef.current) fitActive();
    });
  }, [fitActive]);

  // 调字号（delta 正负）：应用到本 group 所有终端 + 存盘 + 重 fit
  const bumpFontSize = useCallback(
    (delta: number) => {
      const next = Math.min(28, Math.max(9, fontSizeRef.current + delta));
      if (next === fontSizeRef.current) return;
      fontSizeRef.current = next;
      setFontSizeState(next);
      for (const s of sessionsRef.current) {
        s.term.options.fontSize = next;
        s.lastCols = -1; // 强制下次 fit 重算（字号变了行列数会变）
      }
      updatePrefs((draft) => {
        draft.term_font_size = next;
      });
      fitActive();
    },
    [fitActive],
  );

  // 起一个 PTY（懒启动，带并发锁）。返回 sessionId。
  const ensurePty = useCallback(
    async (s: TermSession): Promise<string | null> => {
      if (s.sessionId) return s.sessionId;
      if (s.starting) return s.starting;
      const task = (async (): Promise<string | null> => {
        // 启动前清除旧退出态；并用局部 exitedEarly 防止「PTY 秒退、onExit 早于 term_open 返回」
        // 时误把已死会话重新标成活跃并挂上死 sessionId。
        if (s.exited) {
          s.exited = false;
          s.exitCode = null;
          syncTab(s);
        }
        let exitedEarly = false;
        try {
          const onData = new Channel<number[]>();
          onData.onmessage = (bytes) => {
            if (s.disposed) return;
            // 后台标签（group 不可见，或不是当前激活标签）有输出 → 点亮未读。
            if (!openRef.current || s.key !== activeKeyRef.current) markUnread(s);
            s.term.write(new Uint8Array(bytes), () => {
              const buf = s.term.buffer.active;
              const atBottom = buf.viewportY >= buf.baseY - 1;
              if (atBottom) s.term.scrollToBottom();
            });
          };
          const onExit = new Channel<number | null>();
          onExit.onmessage = (code) => {
            if (s.disposed) return;
            exitedEarly = true;
            s.sessionId = null;
            s.exited = true;
            s.exitCode = typeof code === "number" ? code : null;
            syncTab(s);
            const suffix = s.exitCode != null ? ` (code ${s.exitCode})` : "";
            s.term.writeln(`\r\n\x1b[2m[Process exited${suffix} — press Enter to restart]\x1b[0m`);
          };
          const sid = await invoke<string>("term_open", {
            cols: s.term.cols || 80,
            rows: s.term.rows || 24,
            onData,
            onExit,
            cwd: cwdRef.current ?? null,
          });
          if (s.disposed) {
            invoke("term_close", { sessionId: sid }).catch(() => {});
            return null;
          }
          if (exitedEarly) {
            return null;
          }
          s.sessionId = sid;
          return sid;
        } catch (e) {
          if (!s.disposed) {
            s.exited = true;
            s.exitCode = null;
            syncTab(s);
            s.term.writeln(`\x1b[31mFailed to open terminal: ${String(e)}\x1b[0m`);
          }
          return null;
        } finally {
          s.starting = null;
        }
      })();
      s.starting = task;
      return task;
    },
    [markUnread, syncTab],
  );

  // 原地重开已退出的终端标签（保留标签位置、标题回落默认、保留历史回滚）
  const restartTerm = useCallback(
    (key: number) => {
      const s = sessionsRef.current.find((x) => x.key === key);
      if (!s || s.disposed || s.sessionId || s.starting) return;
      s.exited = false;
      s.exitCode = null;
      s.title = s.defaultTitle;
      syncTab(s);
      s.term.write(SOFT_RESET_SEQ);
      void ensurePty(s).then((sid) => {
        if (!sid || s.disposed) return;
        s.lastCols = s.term.cols;
        s.lastRows = s.term.rows;
        invoke("term_resize", { sessionId: sid, cols: s.term.cols, rows: s.term.rows }).catch(() => {});
        if (s.key === activeKeyRef.current) s.term.focus();
      });
    },
    [ensurePty, syncTab],
  );

  // 新建一个终端标签
  const newTerm = useCallback((): TermSession | undefined => {
    const host = hostRef.current;
    if (!host) return;
    const key = ++seqRef.current;
    const el = document.createElement("div");
    el.style.cssText = "position:absolute;inset:0;padding:6px 8px;";
    host.appendChild(el);

    const term = new XTerm({
      // 字体栈：显式给足半角回退 + CJK 具名 fallback，防止 WebKit/Tauri canvas 回退错位。
      fontFamily:
        '"JetBrains Mono", Menlo, Monaco, "SF Mono", Consolas, "DejaVu Sans Mono", "PingFang SC", "Microsoft YaHei", "Noto Sans Mono CJK SC", monospace',
      fontSize: fontSizeRef.current,
      lineHeight: 1.2,
      cursorBlink: true,
      theme: TERM_THEME,
      scrollback: 5000,
      // mac：Option 当 Meta（Claude Code 的 Option+Enter 换行、readline 的 Alt+B/F 才能用）
      macOptionIsMeta: HOST_OS === "macos",
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    // 可点链接：只经后端 open_url 白名单（http/https）在系统默认浏览器打开。
    const links = new WebLinksAddon((_ev, uri) => {
      invoke("open_url", { url: uri }).catch(() => {});
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(links);
    term.open(el);

    const defaultTitle = `Terminal ${key}`;
    const s: TermSession = {
      key,
      defaultTitle,
      title: defaultTitle,
      term,
      fit,
      search,
      sessionId: null,
      starting: null,
      el,
      disposed: false,
      lastCols: 0,
      lastRows: 0,
      unread: false,
      bell: false,
      exited: false,
      exitCode: null,
    };

    // OSC 标题：claude / codex / shell 设窗口标题时同步更新标签名。
    term.onTitleChange((raw) => {
      if (s.disposed) return;
      const next = cleanOscTitle(raw, s.defaultTitle);
      if (next === s.title) return;
      s.title = next;
      syncTab(s);
    });

    // 搜索结果统计：只同步当前激活标签。
    search.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (s.disposed || s.key !== activeKeyRef.current) return;
      setSearchMatch({ index: resultIndex, count: resultCount });
    });

    // —— 终端响铃（bell）——
    term.onBell(() => {
      const visibleActive = openRef.current && s.key === activeKeyRef.current;
      if (visibleActive) return;
      markUnread(s, true);
      try {
        const w = getCurrentWindow();
        w.isFocused()
          .then((f) => {
            if (!f) w.requestUserAttention(UserAttentionType.Critical);
          })
          .catch(() => {});
      } catch {
        /* 非 Tauri 环境（测试/浏览器）→ 忽略 */
      }
    });

    term.onData((d) => {
      // 焦点上报泄漏防护（DECSET 1004）
      if (d === "\x1b[I" || d === "\x1b[O") return;
      // 进程已退出时按回车 → 原地重启 PTY
      if (s.exited) {
        if (d === "\r" || d === "\n") restartTerm(s.key);
        return;
      }
      if (s.sessionId) invoke("term_write", { sessionId: s.sessionId, data: d }).catch(() => {});
    });

    const writeToPty = (text: string) => {
      if (!text || !s.sessionId) return;
      // CRLF/LF 统一成 CR（PTY 行尾用 \r），避免多敲回车
      const data = text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
      invoke("term_write", { sessionId: s.sessionId, data }).catch(() => {});
    };
    const pasteFromClipboard = () => {
      invoke<string>("clipboard_read_image")
        .then(writeToPty)
        .catch(() =>
          invoke<string>("clipboard_read")
            .then(writeToPty)
            .catch(() => {
              navigator.clipboard.readText().then(writeToPty).catch(() => {});
            }),
        );
    };
    const copySelection = (sel: string) => {
      invoke("clipboard_write", { text: sel }).catch(() => {
        navigator.clipboard.writeText(sel).catch(() => {});
      });
    };
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      switch (termKeyAction(e, HOST_OS, term.getSelection() !== "")) {
        case "paste":
          e.preventDefault();
          pasteFromClipboard();
          return false;
        case "copy":
          copySelection(term.getSelection());
          return false;
        case "swallow":
          return false;
        case "fontUp":
          bumpFontSize(1);
          return false;
        case "fontDown":
          bumpFontSize(-1);
          return false;
        case "fontReset":
          bumpFontSize(14 - fontSizeRef.current);
          return false;
        case "softReset":
          e.preventDefault();
          s.term.write(SOFT_RESET_SEQ);
          return false;
        default:
          return true;
      }
    });
    // 选中即复制（终端惯例）
    term.onSelectionChange(() => {
      const sel = term.getSelection();
      if (sel) copySelection(sel);
    });
    // 右键直接粘贴
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      pasteFromClipboard();
    });
    // 浏览器原生 paste 事件兜底
    el.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text");
      if (text) {
        e.preventDefault();
        writeToPty(text);
      } else if (e.clipboardData?.items.length) {
        e.preventDefault();
        pasteFromClipboard();
      }
    });

    sessionsRef.current.push(s);
    setTabs((t) => [...t, toTabInfo(s)]);
    setActiveKey(key);
    setTimeout(() => {
      if (s.disposed) return;
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
      ensurePty(s).then((sid) => {
        if (s.disposed) {
          if (sid) invoke("term_close", { sessionId: sid }).catch(() => {});
          return;
        }
        if (s.sessionId) {
          s.lastCols = term.cols;
          s.lastRows = term.rows;
          invoke("term_resize", { sessionId: s.sessionId, cols: term.cols, rows: term.rows }).catch(() => {});
        }
      });
      if (openRef.current && s.key === activeKeyRef.current) term.focus();
    }, 50);
    return s;
  }, [bumpFontSize, ensurePty, markUnread, restartTerm, setActiveKey, syncTab]);

  // 关闭一个终端标签
  const closeTerm = useCallback((key: number) => {
    const arr = sessionsRef.current;
    const idx = arr.findIndex((x) => x.key === key);
    if (idx < 0) return;
    const s = arr[idx];
    s.disposed = true;
    releaseWebgl(s);
    if (s.sessionId) invoke("term_close", { sessionId: s.sessionId }).catch(() => {});
    s.term.dispose();
    s.el.remove();
    arr.splice(idx, 1);
    setTabs((t) => t.filter((x) => x.key !== key));
    if (arr.length === 0 && cwdRef.current) removeTabRecord(normDir(cwdRef.current));
    setActiveKeyState((cur) => {
      if (cur !== key) return cur;
      const next = arr[idx] ?? arr[idx - 1] ?? null;
      const nk = next ? next.key : null;
      if (nk != null) requestAnimationFrame(() => next?.term.focus());
      return nk;
    });
  }, []);

  // 首次打开项目时恢复标签布局：按 prefs.json 记录建 count 个标签并激活第 active 个
  const restoreTabs = useCallback(() => {
    const dirKey = cwdRef.current ? normDir(cwdRef.current) : null;
    const rec = dirKey ? getPrefs().term_tabs[dirKey] : undefined;
    const rawCount = rec?.count;
    const n = typeof rawCount === "number" && Number.isFinite(rawCount) ? Math.floor(rawCount) : 1;
    const count = Math.min(8, Math.max(1, n));
    const rawActive = rec?.active;
    const a = typeof rawActive === "number" && Number.isFinite(rawActive) ? Math.floor(rawActive) : 0;
    const targetIdx = Math.min(count - 1, Math.max(0, a));

    const created: TermSession[] = [];
    for (let i = 0; i < count; i++) {
      const s = newTerm();
      if (s) created.push(s);
    }
    if (!created.length) return;
    setTabs(sessionsRef.current.map(toTabInfo));

    const target = created[Math.min(targetIdx, created.length - 1)] ?? created[created.length - 1];
    setActiveKeyState(target.key);
    activeKeyRef.current = target.key;
    if (created.length > 1) {
      setTimeout(() => {
        if (!target.disposed && openRef.current) target.term.focus();
      }, 200);
    }
    setTimeout(() => clearUnread(created.map((x) => x.key)), 1200);

    restoredRef.current = true;
  }, [newTerm, clearUnread]);

  // 保存标签布局到 prefs.json（sessions 为空时不覆盖）
  useEffect(() => {
    if (!restoredRef.current) return;
    if (sessionsRef.current.length === 0) return;
    const dirKey = cwdRef.current ? normDir(cwdRef.current) : null;
    if (!dirKey) return;
    const idx = sessionsRef.current.findIndex((x) => x.key === activeKey);
    if (idx < 0) return;
    const prev = getPrefs().term_tabs[dirKey];
    const count = sessionsRef.current.length;
    if (prev && prev.count === count && prev.active === idx) return;
    updatePrefs((draft) => {
      draft.term_tabs[dirKey] = { count, active: idx };
    });
  }, [tabs.length, activeKey]);

  // group 重新可见（false→true）→ 清掉当前激活标签的未读/响铃。
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const k = activeKeyRef.current;
      if (k != null) clearUnread([k]);
    }
    prevOpenRef.current = open;
  }, [open, clearUnread]);

  // 切换显示 + 单活跃 WebGL 租借：
  // 只有当前可见项目的当前激活标签持有 WebglAddon；切走或隐藏立即 release，保证全应用 context ≤ 1。
  useEffect(() => {
    let activeSession: TermSession | undefined;
    for (const s of sessionsRef.current) {
      const isCur = s.key === activeKey;
      s.el.style.display = isCur ? "block" : "none";
      if (isCur) activeSession = s;
    }
    if (!open) {
      if (webglOwner && sessionsRef.current.includes(webglOwner.session)) {
        releaseWebgl();
      }
      return;
    }
    fitActive();
    if (!activeSession) return;
    const target = activeSession;
    const id = requestAnimationFrame(() => {
      if (openRef.current && activeKeyRef.current === target.key && !target.disposed) {
        acquireWebgl(target);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [activeKey, open, fitActive]);

  // 可见时：没有任何终端就按持久化记录恢复标签；有就 fit 当前。
  useEffect(() => {
    if (!open) return;
    if (sessionsRef.current.length === 0) {
      restoreTabs();
    } else {
      fitActive();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 在当前激活终端（没有则新建，已退出则自动重开）跑一条命令
  const runInActive = useCallback(
    (cmd: string) => {
      void (async () => {
        let s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
        if (!s) s = newTerm();
        if (!s) return;
        if (s.exited) {
          s.exited = false;
          s.exitCode = null;
          syncTab(s);
        }
        const sid = await ensurePty(s);
        if (!sid) return;
        await invoke("term_write", { sessionId: sid, data: cmd + "\r" }).catch(() => {});
        s.term.focus();
      })();
    },
    [newTerm, ensurePty, syncTab],
  );

  // 往当前激活终端写原始文本（不回车）—— 拖放文件/图片/文件夹落路径用
  const pasteToActive = useCallback(
    (text: string) => {
      if (!text) return;
      void (async () => {
        let s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
        if (!s) s = newTerm();
        if (!s) return;
        if (s.exited) {
          s.exited = false;
          s.exitCode = null;
          syncTab(s);
        }
        const sid = await ensurePty(s);
        if (!sid) return;
        await invoke("term_write", { sessionId: sid, data: text }).catch(() => {});
        s.term.focus();
      })();
    },
    [newTerm, ensurePty, syncTab],
  );

  const resetActive = useCallback(() => {
    const s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
    if (!s) return;
    s.term.write(SOFT_RESET_SEQ);
    s.term.focus();
  }, []);

  const focusActive = useCallback(() => {
    const s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
    if (s && !s.disposed) s.term.focus();
  }, []);

  const findInActive = useCallback((query: string, opts: FindOptions): boolean => {
    const s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
    if (!s || s.disposed) return false;
    if (!query) {
      s.search.clearDecorations();
      setSearchMatch({ index: -1, count: 0 });
      return false;
    }
    const searchOpts = {
      caseSensitive: opts.caseSensitive,
      regex: opts.regex,
      incremental: opts.incremental,
      decorations: SEARCH_DECORATIONS,
    };
    try {
      const ok = opts.dir === "prev" ? s.search.findPrevious(query, searchOpts) : s.search.findNext(query, searchOpts);
      if (!ok) setSearchMatch({ index: -1, count: 0 });
      return ok;
    } catch {
      // 用户输入不完整正则（如 `[`）时，静默返回无命中，不报错崩面板
      setSearchMatch({ index: -1, count: 0 });
      return false;
    }
  }, []);

  const clearSearchInActive = useCallback(() => {
    const s = sessionsRef.current.find((x) => x.key === activeKeyRef.current);
    if (s && !s.disposed) {
      try {
        s.search.clearDecorations();
      } catch {
        /* ignore */
      }
    }
    setSearchMatch({ index: -1, count: 0 });
  }, []);

  // 容器尺寸变化 → 统一防抖 fit
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => fitActive());
    ro.observe(host);
    return () => ro.disconnect();
  }, [fitActive]);

  // 卸载：释放 WebGL + 关掉本 group 所有 PTY
  useEffect(() => {
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      for (const s of sessionsRef.current) {
        s.disposed = true;
        releaseWebgl(s);
        if (s.sessionId) invoke("term_close", { sessionId: s.sessionId }).catch(() => {});
        s.term.dispose();
      }
      sessionsRef.current = [];
      restoredRef.current = false;
    };
  }, []);

  return {
    hostRef,
    tabs,
    activeKey,
    setActiveKey,
    newTerm,
    closeTerm,
    restartTerm,
    runInActive,
    pasteToActive,
    fontSize,
    bumpFontSize,
    resetActive,
    focusActive,
    searchMatch,
    findInActive,
    clearSearchInActive,
  };
}
