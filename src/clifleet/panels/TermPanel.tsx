/**
 * 项目终端面板 —— 在项目文件夹（cwd）里开终端，跑 claude / codex 等 CLI。
 *
 * 复用 useTermGroup 引擎。每个项目一个 TermPanel 实例 = 一个独立终端 group。
 * PTY 保活：切项目时父级用 display:none 隐藏，本组件不卸载 → PTY 续跑；
 * 只有「关闭项目」父级才卸载本组件，useTermGroup 的卸载 effect 关掉本项目所有 PTY。
 */
import { useEffect, useRef, useState } from "react";
import { Plus, X, RotateCcw, Search, ChevronUp, ChevronDown, RefreshCw } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useI18n } from "../../i18n";
import { useTermGroup } from "../term/useTermGroup";
import { appKeyAction, HOST_OS } from "../term/keymap";
import { getPrefs, subscribePrefs, updatePrefs, type QuickTool } from "../prefs";
import "@xterm/xterm/css/xterm.css";

/** 把拖入的路径列表拼成命令行片段：含空格/特殊字符的路径加双引号，多个空格分隔，末尾留一个空格。 */
function pathsToCmdText(paths: string[]): string {
  const quote = (p: string) => (/[\s"'`$&|;()<>]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);
  return paths.map(quote).join(" ") + " ";
}

/** 终端顶栏一键启动的常用 AI 编程 CLI（默认集，用户可改）。点一下发进当前终端执行。 */
const DEFAULT_QUICK_TOOLS: QuickTool[] = [
  { label: "claude", cmd: "claude" }, // Claude Code
  { label: "codex", cmd: "codex" }, // OpenAI Codex CLI
  { label: "opencode", cmd: "opencode" }, // opencode
  { label: "pi", cmd: "pi" }, // pi coding agent
];

/** 历史默认集（按 cmd 序列比对）——用于一次性迁移。
 *  只有当用户列表恰好等于某个旧默认集（说明他没改过）时才换成新默认集；
 *  用户自己加过/删过的列表一律不动（不静默覆盖用户数据）。 */
const LEGACY_DEFAULT_CMDS: string[] = ["claude,codex,gemini,opencode,aider", "claude,codex,gemini,opencode,pi"];

function resolveQuickTools(raw: QuickTool[] | undefined): QuickTool[] {
  if (!raw || !raw.length) return DEFAULT_QUICK_TOOLS;
  if (LEGACY_DEFAULT_CMDS.includes(raw.map((x) => x.cmd).join(","))) return DEFAULT_QUICK_TOOLS;
  return raw;
}

export function TermPanel({ cwd, active }: { cwd: string; active: boolean }) {
  const { t } = useI18n();
  const {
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
  } = useTermGroup({
    open: active,
    cwd,
  });

  // —— 终端内搜索条状态 ——
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regexMode, setRegexMode] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  };
  const closeSearch = () => {
    setSearchOpen(false);
    clearSearchInActive();
    focusActive();
  };

  // 搜索词 / 选项 / 激活标签变动时，增量更新高亮
  useEffect(() => {
    if (!searchOpen) return;
    if (!searchQuery) {
      clearSearchInActive();
      return;
    }
    findInActive(searchQuery, { dir: "next", caseSensitive, regex: regexMode, incremental: true });
  }, [searchOpen, searchQuery, caseSensitive, regexMode, activeKey, findInActive, clearSearchInActive]);

  // 拖放落路径：拖文件/图片/文件夹到本终端区 → 把真实路径写进当前命令行（不自动回车）。
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => {
    if (!active) return;
    let un: (() => void) | undefined;
    let cancelled = false;
    const hostHit = (x: number, y: number) => {
      const el = hostRef.current;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const cx = x / dpr;
      const cy = y / dpr;
      return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
    };
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "over") {
          setDragOver(hostHit(p.position.x, p.position.y));
        } else if (p.type === "drop") {
          const hit = hostHit(p.position.x, p.position.y);
          setDragOver(false);
          if (hit && p.paths && p.paths.length) pasteToActive(pathsToCmdText(p.paths));
        } else {
          setDragOver(false);
        }
      })
      .then((f) => {
        if (cancelled) f();
        else un = f;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      un?.();
    };
  }, [active, hostRef, pasteToActive]);

  // —— 应用级标签/搜索快捷键（window 捕获阶段）——
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const action = appKeyAction(e, HOST_OS);
      if (!action) return;
      const tgt = e.target as HTMLElement | null;
      const inXterm = !!tgt && typeof tgt.closest === "function" && !!tgt.closest(".xterm");
      const inSearchBox = tgt === searchInputRef.current;
      // 行内表单里不抢标签键，但「再次按 Cmd+F / Ctrl+Shift+F」允许在搜索框内聚焦/全选
      if (tgt && !inXterm && !(action === "find" && inSearchBox)) {
        const tag = tgt.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tgt.isContentEditable) return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (action === "find") {
        openSearch();
      } else if (action === "newTab") {
        newTerm();
      } else if (action === "closeTab") {
        if (activeKey != null) closeTerm(activeKey);
      } else if (action === "nextTab" || action === "prevTab") {
        if (!tabs.length) return;
        const idx = tabs.findIndex((x) => x.key === activeKey);
        const base = idx < 0 ? 0 : idx;
        const step = action === "nextTab" ? 1 : -1;
        const next = tabs[(base + step + tabs.length) % tabs.length];
        if (next) setActiveKey(next.key);
      } else {
        const n = parseInt(action.slice(3), 10);
        const target = tabs[n - 1];
        if (target) setActiveKey(target.key);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, tabs, activeKey, newTerm, closeTerm, setActiveKey]);

  // 关闭防误触：运行中的标签两击确认，已退出的标签一击即关
  const [confirmKey, setConfirmKey] = useState<number | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseClick = (key: number, exited: boolean) => {
    if (exited || confirmKey === key) {
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      setConfirmKey(null);
      closeTerm(key);
    } else {
      setConfirmKey(key);
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirmKey(null), 2000);
    }
  };
  useEffect(() => () => {
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
  }, []);

  // 快捷词：落盘 prefs.json，跨项目面板实时同步
  const [quickTools, setQuickTools] = useState<QuickTool[]>(() => resolveQuickTools(getPrefs().quick_tools));
  useEffect(() => {
    return subscribePrefs((p) => {
      setQuickTools(resolveQuickTools(p.quick_tools));
    });
  }, []);
  const [pendingDel, setPendingDel] = useState<number | null>(null);
  const delTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (delTimer.current) clearTimeout(delTimer.current);
  }, []);
  const saveQuickTools = (next: QuickTool[]) => {
    setQuickTools(next);
    updatePrefs((draft) => {
      draft.quick_tools = next;
    });
  };
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newCmd, setNewCmd] = useState("");
  const submitNew = () => {
    const label = newLabel.trim();
    const cmd = newCmd.trim();
    if (!label || !cmd) return;
    saveQuickTools([...quickTools, { label: label.slice(0, 24), cmd: cmd.slice(0, 200) }]);
    setAdding(false);
    setNewLabel("");
    setNewCmd("");
  };

  const findShortcutHint = HOST_OS === "macos" ? "⌘F" : "Ctrl+Shift+F";

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 标签栏 */}
      <div className="flex items-center h-8 px-2 gap-1 border-b border-white/[0.06] bg-bg-1 shrink-0">
        <div className="flex items-center gap-1 min-w-0 shrink overflow-x-auto">
          {tabs.map((tab) => {
            const pending = confirmKey === tab.key;
            const isActive = tab.key === activeKey;
            const statusTip = tab.exited
              ? t("Process exited — click restart or press Enter in terminal")
              : tab.bell
                ? t("This tab is waiting for you (terminal bell)")
                : tab.unread
                  ? t("New output in this tab")
                  : "";
            const fullTip = statusTip ? `${tab.title} — ${statusTip}` : tab.title;
            return (
              <div
                key={tab.key}
                onClick={() => setActiveKey(tab.key)}
                title={fullTip}
                className={
                  "group flex items-center gap-1.5 h-6 pl-2.5 pr-1 rounded cursor-pointer text-[12px] shrink-0 " +
                  (isActive
                    ? "bg-accent/[0.12] text-ink-0"
                    : "text-ink-3 hover:bg-white/[0.04]" + (tab.unread && !tab.exited ? " ring-1 ring-inset ring-accent/30" : "")) +
                  (tab.exited ? " opacity-70" : "")
                }
              >
                {/* 状态点：已退出灰点 > 响铃红点 > 未读蓝点 */}
                {tab.exited ? (
                  <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-ink-5" />
                ) : (tab.bell || tab.unread) ? (
                  <span className={"w-1.5 h-1.5 rounded-full shrink-0 " + (tab.bell ? "bg-danger-500" : "bg-accent")} />
                ) : null}
                <span className={"whitespace-nowrap max-w-[160px] truncate" + (tab.exited ? " line-through decoration-ink-5/60" : "")}>
                  {tab.title}
                </span>
                {tab.exited && (
                  <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveKey(tab.key);
                      restartTerm(tab.key);
                    }}
                    className="inline-flex items-center justify-center w-4 h-4 rounded text-accent-400 hover:text-ink-0 hover:bg-accent/[0.22]"
                    title={t("Restart terminal")}
                  >
                    <RefreshCw size={10} />
                  </button>
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseClick(tab.key, tab.exited);
                  }}
                  className={
                    "inline-flex items-center justify-center w-4 h-4 rounded ml-0.5 transition-all " +
                    (pending
                      ? "opacity-100 bg-danger-500/90 text-white"
                      : "opacity-0 group-hover:opacity-100 text-ink-4 hover:text-ink-1 hover:bg-white/[0.08]")
                  }
                  title={pending ? t("Click again to confirm close") : t("Close this terminal")}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            onClick={() => newTerm()}
            className="inline-flex items-center justify-center w-6 h-6 rounded text-ink-2 bg-white/[0.04] border border-white/[0.10] hover:text-ink-0 hover:bg-accent/[0.18] hover:border-accent/40 shrink-0 transition-colors"
            title={t("New terminal tab")}
          >
            <Plus size={14} />
          </button>
        </div>
        {/* 快捷词：点=运行，右键=删除 */}
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto flex-1 pl-2 ml-1 border-l border-white/[0.06] no-scrollbar">
          {quickTools.map((q, i) => (
            <button
              key={q.label + i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runInActive(q.cmd)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (pendingDel === i) {
                  setPendingDel(null);
                  saveQuickTools(quickTools.filter((_, j) => j !== i));
                } else {
                  setPendingDel(i);
                  if (delTimer.current) clearTimeout(delTimer.current);
                  delTimer.current = setTimeout(() => setPendingDel(null), 2000);
                }
              }}
              title={
                pendingDel === i
                  ? t("Click again to remove this quick command")
                  : t("Run in terminal: {cmd} (right-click to remove)", { cmd: q.cmd })
              }
              className={
                "h-6 px-2 rounded text-[11px] transition-colors shrink-0 " +
                (pendingDel === i ? "bg-danger-500/90 text-white" : "text-ink-3 hover:text-ink-0 hover:bg-accent/[0.14]")
              }
            >
              {q.label}
            </button>
          ))}
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setAdding((a) => !a);
              setNewLabel("");
              setNewCmd("");
            }}
            title={t("Add a quick command")}
            className="h-6 w-6 inline-flex items-center justify-center rounded text-ink-4 hover:text-ink-0 hover:bg-white/[0.06] shrink-0"
          >
            <Plus size={12} />
          </button>
        </div>
        {/* 右端：搜索 + 字号调节 + 软重置 */}
        <div className="flex items-center gap-0.5 pl-2 ml-1 border-l border-white/[0.06] shrink-0">
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (searchOpen ? closeSearch() : openSearch())}
            title={t("Search in terminal ({shortcut})", { shortcut: findShortcutHint })}
            className={
              "inline-flex items-center justify-center w-6 h-6 rounded mr-1 " +
              (searchOpen ? "bg-accent/[0.18] text-accent-400" : "text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]")
            }
          >
            <Search size={12} />
          </button>
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => bumpFontSize(-1)}
            title={t("Decrease font size (Ctrl -)")}
            className="inline-flex items-center justify-center w-5 h-5 rounded text-[13px] leading-none text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
          >
            −
          </button>
          <span className="text-[10px] text-ink-4 tabular-nums w-4 text-center" title={t("Current font size")}>
            {fontSize}
          </span>
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => bumpFontSize(1)}
            title={t("Increase font size (Ctrl +)")}
            className="inline-flex items-center justify-center w-5 h-5 rounded text-[13px] leading-none text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
          >
            +
          </button>
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={resetActive}
            title={t(
              "Reset terminal (Ctrl+Shift+R): clears mouse garbage, screen artifacts, and lost-cursor states left behind when claude/codex-style TUIs crash",
            )}
            className="inline-flex items-center justify-center w-6 h-6 rounded ml-1 text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>
      {/* 行内添加快捷词表单 */}
      {adding && (
        <div className="flex items-center gap-1.5 h-9 px-2 border-b border-white/[0.06] bg-bg-1 shrink-0">
          <input
            autoFocus
            placeholder={t("Name (e.g. claude)")}
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitNew();
              else if (e.key === "Escape") setAdding(false);
            }}
            className="w-32 h-6 px-2 rounded bg-black/20 border border-white/[0.14] focus:border-accent/60 text-[12px] text-ink-0 outline-none"
          />
          <input
            placeholder={t("Command (e.g. claude --continue)")}
            value={newCmd}
            onChange={(e) => setNewCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitNew();
              else if (e.key === "Escape") setAdding(false);
            }}
            className="flex-1 min-w-0 h-6 px-2 rounded bg-black/20 border border-white/[0.14] focus:border-accent/60 text-[12px] text-ink-0 outline-none font-mono"
          />
          <button
            onClick={submitNew}
            title={t("Save")}
            className="h-6 px-2.5 rounded text-[11.5px] bg-accent/[0.14] text-accent-400 hover:bg-accent/[0.20] shrink-0"
          >
            {t("Save")}
          </button>
          <button
            onClick={() => setAdding(false)}
            title={t("Cancel")}
            className="h-6 px-2.5 rounded text-[11.5px] text-ink-3 hover:text-ink-0 hover:bg-white/[0.06] shrink-0"
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      {/* 终端宿主 + 浮动搜索条 + 拖放提示 */}
      <div ref={hostRef} className="relative flex-1 min-h-0 bg-[#0d0d0f]">
        {searchOpen && (
          <div className="absolute top-2 right-3 z-20 flex items-center gap-1 px-2 py-1 rounded-md border border-white/[0.12] bg-bg-1/95 shadow-lg backdrop-blur-sm">
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeSearch();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  findInActive(searchQuery, {
                    dir: e.shiftKey ? "prev" : "next",
                    caseSensitive,
                    regex: regexMode,
                  });
                }
              }}
              placeholder={t("Find in terminal…")}
              className="w-44 h-6 px-1.5 rounded bg-black/30 border border-white/[0.10] focus:border-accent/60 text-[12px] text-ink-0 outline-none font-mono"
            />
            <span className="text-[10.5px] text-ink-4 tabular-nums min-w-[38px] text-center select-none">
              {!searchQuery
                ? ""
                : searchMatch.count > 0
                  ? `${searchMatch.index >= 0 ? searchMatch.index + 1 : 1}/${searchMatch.count}`
                  : t("0/0")}
            </span>
            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              title={t("Match case")}
              className={
                "h-6 px-1.5 rounded text-[11px] font-mono " +
                (caseSensitive ? "bg-accent/[0.22] text-accent-400" : "text-ink-4 hover:text-ink-1 hover:bg-white/[0.06]")
              }
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setRegexMode((v) => !v)}
              title={t("Use regular expression")}
              className={
                "h-6 px-1.5 rounded text-[11px] font-mono " +
                (regexMode ? "bg-accent/[0.22] text-accent-400" : "text-ink-4 hover:text-ink-1 hover:bg-white/[0.06]")
              }
            >
              .*
            </button>
            <button
              type="button"
              onClick={() => findInActive(searchQuery, { dir: "prev", caseSensitive, regex: regexMode })}
              title={t("Previous match (Shift+Enter)")}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              onClick={() => findInActive(searchQuery, { dir: "next", caseSensitive, regex: regexMode })}
              title={t("Next match (Enter)")}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
            >
              <ChevronDown size={13} />
            </button>
            <button
              type="button"
              onClick={closeSearch}
              title={t("Close search (Esc)")}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-ink-4 hover:text-ink-0 hover:bg-white/[0.06]"
            >
              <X size={12} />
            </button>
          </div>
        )}
        {dragOver && (
          <div className="pointer-events-none absolute inset-1 z-20 rounded-md border-2 border-dashed border-accent/70 bg-accent/[0.08] flex items-center justify-center">
            <span className="text-[12px] text-accent-400 bg-bg-2/90 px-2.5 py-1 rounded">
              {t("Drop to insert the path into the command line")}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
