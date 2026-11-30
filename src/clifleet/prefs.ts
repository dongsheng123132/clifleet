/**
 * 集中式用户偏好存储 —— 持久化到 Rust 侧 `app_home()/prefs.json`，彻底退出 WebView localStorage。
 *
 * 目的：
 * 1. 便携无痕：绿色包运行时全部偏好（含项目路径的标签布局、字号、快捷词、侧栏、语言）
 *    都写在 `portable-data/prefs.json`，拔走 U 盘后宿主机零痕迹、换机 100% 还原。
 * 2. 安全防覆写：即使启动时 `get_prefs` 超过 500ms（如 U 盘冷启动/杀软扫描），
 *    在真正读回磁盘数据前也绝不调用 `save_prefs` 覆写磁盘；迟到的读取结果会重放期间的
 *    内存改动后再落盘，杜绝空默认覆盖用户整份 `prefs.json`。
 * 3. 无痛迁移：普通安装版与 macOS 首次启动若检测到旧 localStorage，自动迁入 prefs.json 并清除旧 key。
 */
import { invoke } from "@tauri-apps/api/core";

export type QuickTool = { label: string; cmd: string };
export type TabRecord = { count: number; active: number };
export type SidebarSort = "default" | "recent";

export type Prefs = {
  version: number;
  lang?: "zh" | "en";
  sidebar_collapsed?: boolean;
  sidebar_sort?: SidebarSort;
  term_font_size?: number;
  quick_tools?: QuickTool[];
  term_tabs: Record<string, TabRecord>;
};

const LEGACY_KEYS = {
  lang: "clifleet.lang",
  sidebarCollapsed: "clifleet.sidebar.collapsed",
  termFont: "clifleet.term.font",
  quickTools: "clifleet.quickTools",
  termTabs: "clifleet.term.tabs.v1",
} as const;

let cache: Prefs = { version: 1, term_tabs: {} };
const listeners = new Set<(prefs: Prefs) => void>();

// 只有等 get_prefs 真正返回（hydrated=true）后才允许写盘，避免慢速磁盘超时后用空默认覆写整份 prefs.json。
let hydrated = false;
const pendingMutations: Array<(draft: Prefs) => void> = [];

// 串行写盘：合并短时间内的连续写入，避免并发 invoke 把 prefs.json 写乱序。
let saving = false;
let dirty = false;

function clonePrefs(src: Prefs): Prefs {
  return {
    ...src,
    term_tabs: { ...src.term_tabs },
    quick_tools: src.quick_tools ? src.quick_tools.map((x) => ({ ...x })) : undefined,
  };
}

function flushSave() {
  if (!hydrated) return;
  if (saving) {
    dirty = true;
    return;
  }
  saving = true;
  dirty = false;
  const snapshot = clonePrefs(cache);
  invoke("save_prefs", { prefs: snapshot })
    .catch(() => {
      /* 非 Tauri 预览环境或磁盘只读：内存仍可用，不阻断交互 */
    })
    .finally(() => {
      saving = false;
      if (dirty) flushSave();
    });
}

function normalizeLoaded(raw: Partial<Prefs> | null | undefined): Prefs {
  const tabs: Record<string, TabRecord> = {};
  if (raw?.term_tabs && typeof raw.term_tabs === "object" && !Array.isArray(raw.term_tabs)) {
    for (const [k, v] of Object.entries(raw.term_tabs)) {
      if (!k || !v || typeof v.count !== "number" || typeof v.active !== "number") continue;
      const count = Math.min(8, Math.max(1, Math.floor(v.count)));
      const active = Math.min(count - 1, Math.max(0, Math.floor(v.active)));
      tabs[k] = { count, active };
    }
  }
  return {
    version: 1,
    lang: raw?.lang === "zh" || raw?.lang === "en" ? raw.lang : undefined,
    sidebar_collapsed: typeof raw?.sidebar_collapsed === "boolean" ? raw.sidebar_collapsed : undefined,
    sidebar_sort: raw?.sidebar_sort === "default" || raw?.sidebar_sort === "recent" ? raw.sidebar_sort : undefined,
    term_font_size:
      typeof raw?.term_font_size === "number" && Number.isFinite(raw.term_font_size)
        ? Math.min(28, Math.max(9, Math.round(raw.term_font_size)))
        : undefined,
    quick_tools: Array.isArray(raw?.quick_tools)
      ? raw.quick_tools
          .filter((x) => x && typeof x.label === "string" && typeof x.cmd === "string")
          .map((x) => ({ label: x.label.slice(0, 24), cmd: x.cmd.slice(0, 200) }))
      : undefined,
    term_tabs: tabs,
  };
}

/** 一次性从旧 localStorage 迁入 prefs.json 并清掉所有旧 key（普通安装版与 macOS）。 */
function migrateLegacyLocalStorage(target: Prefs): boolean {
  let migrated = false;
  try {
    if (typeof localStorage === "undefined") return false;
    const rawLang = localStorage.getItem(LEGACY_KEYS.lang);
    if (!target.lang && (rawLang === "zh" || rawLang === "en")) {
      target.lang = rawLang;
      migrated = true;
    }
    const rawCol = localStorage.getItem(LEGACY_KEYS.sidebarCollapsed);
    if (target.sidebar_collapsed === undefined && (rawCol === "1" || rawCol === "0")) {
      target.sidebar_collapsed = rawCol === "1";
      migrated = true;
    }
    const rawFont = localStorage.getItem(LEGACY_KEYS.termFont);
    if (target.term_font_size === undefined && rawFont) {
      const n = parseInt(rawFont, 10);
      if (!Number.isNaN(n) && n >= 9 && n <= 28) {
        target.term_font_size = n;
        migrated = true;
      }
    }
    const rawQuick = localStorage.getItem(LEGACY_KEYS.quickTools);
    if (!target.quick_tools && rawQuick) {
      try {
        const arr = JSON.parse(rawQuick);
        if (Array.isArray(arr)) {
          const clean = arr
            .filter((x) => x && typeof x.label === "string" && typeof x.cmd === "string")
            .map((x) => ({ label: x.label.slice(0, 24), cmd: x.cmd.slice(0, 200) }));
          if (clean.length) {
            target.quick_tools = clean;
            migrated = true;
          }
        }
      } catch {
        /* 坏数据直接丢弃 */
      }
    }
    const rawTabs = localStorage.getItem(LEGACY_KEYS.termTabs);
    if (Object.keys(target.term_tabs).length === 0 && rawTabs) {
      try {
        const obj = JSON.parse(rawTabs);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            const rec = v as { count?: unknown; active?: unknown } | null;
            if (!k || !rec || typeof rec.count !== "number" || typeof rec.active !== "number") continue;
            const count = Math.min(8, Math.max(1, Math.floor(rec.count)));
            const active = Math.min(count - 1, Math.max(0, Math.floor(rec.active)));
            target.term_tabs[k] = { count, active };
            migrated = true;
          }
        }
      } catch {
        /* 坏数据直接丢弃 */
      }
    }
    for (const key of Object.values(LEGACY_KEYS)) {
      localStorage.removeItem(key);
    }
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
  return migrated;
}

/**
 * 启动时调用一次（在 React mount 之前）：拉取 prefs.json 并处理一次性迁移。
 * 最多等 500ms 就放行渲染，但后台读取会继续完成并在到达后合并期间的改动再开放写盘，
 * 绝不在读取未完成前拿空默认值覆盖磁盘上的 prefs.json。
 */
export async function initPrefs(): Promise<void> {
  const loadTask = invoke<Partial<Prefs>>("get_prefs")
    .then((loaded) => {
      const merged = normalizeLoaded(loaded);
      const migrated = migrateLegacyLocalStorage(merged);
      const hadPending = pendingMutations.length > 0;
      for (const fn of pendingMutations.splice(0)) {
        fn(merged);
      }
      cache = merged;
      hydrated = true;
      for (const listener of listeners) listener(cache);
      if (migrated || hadPending) flushSave();
    })
    .catch(() => {
      // 非 Tauri 环境或 invoke 不可用：留在内存运行，绝不把空对象覆写到磁盘。
      pendingMutations.length = 0;
      hydrated = false;
    });

  await Promise.race([loadTask, new Promise<void>((resolve) => setTimeout(resolve, 500))]);
}

export function getPrefs(): Prefs {
  return cache;
}

export function updatePrefs(mutator: (draft: Prefs) => void): void {
  const next = clonePrefs(cache);
  mutator(next);
  cache = next;
  for (const fn of listeners) fn(cache);
  if (!hydrated) {
    pendingMutations.push(mutator);
    return;
  }
  flushSave();
}

export function subscribePrefs(fn: (prefs: Prefs) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
