/**
 * 左侧项目列表 —— 支持实时搜索（按名称/路径）+ 最近使用排序切换。
 * 每行 = 项目名（双击重命名）+ 置顶/关闭按钮；点击行切换激活项目。
 * 顶栏 "Projects" + 收起按钮；「Open folder…」选文件夹建项目。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronsLeft, ChevronsRight, Clock, FolderPlus, FolderOpen, Download, Search, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useWorkbench } from "./store";
import { useI18n } from "../i18n";
import { getPrefs, subscribePrefs, updatePrefs, type SidebarSort } from "./prefs";

export function SessionList() {
  const { t } = useI18n();
  const { state, addTask, removeTask, renameTask, reorderTasks, activate, reloadTasks } = useWorkbench();

  // 收起成窄条（44px），只留展开 + 新建项目两个图标。视图偏好落 prefs.json（不写 localStorage）。
  const [collapsed, setCollapsed] = useState<boolean>(() => getPrefs().sidebar_collapsed === true);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      const n = !c;
      updatePrefs((draft) => {
        draft.sidebar_collapsed = n;
      });
      return n;
    });

  // 搜索过滤 + 最近使用排序（340+ 项目下秒找）
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SidebarSort>(() => getPrefs().sidebar_sort ?? "default");
  useEffect(() => {
    return subscribePrefs((p) => {
      if (typeof p.sidebar_collapsed === "boolean") setCollapsed(p.sidebar_collapsed);
      if (p.sidebar_sort === "default" || p.sidebar_sort === "recent") setSortMode(p.sidebar_sort);
    });
  }, []);
  const toggleSort = () => {
    const next: SidebarSort = sortMode === "recent" ? "default" : "recent";
    setSortMode(next);
    updatePrefs((draft) => {
      draft.sidebar_sort = next;
    });
  };

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? state.tasks.filter(
          (task) => task.name.toLowerCase().includes(q) || task.dir.toLowerCase().includes(q),
        )
      : state.tasks;
    if (sortMode === "recent") {
      return [...filtered].sort((a, b) => (b.last_opened_at || 0) - (a.last_opened_at || 0));
    }
    return filtered;
  }, [state.tasks, query, sortMode]);

  const isFiltering = query.trim().length > 0;
  const canReorder = !isFiltering && sortMode === "default";

  const pickFolder = async () => {
    const dir = await openDialog({ directory: true, multiple: false, title: t("Select a project folder") });
    if (typeof dir === "string" && dir) await addTask(dir);
  };

  // 从 U-King 与 DSH 导入项目目录；只读路径清单，不导入对话内容。
  const [importing, setImporting] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [notice, setNotice] = useState<{ text: string; url?: string; linkLabel?: string } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = (text: string, opts?: { url?: string; linkLabel?: string; ttlMs?: number }) => {
    setNotice({ text, url: opts?.url, linkLabel: opts?.linkLabel });
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), opts?.ttlMs ?? 8000);
  };
  const checkUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const r = await invoke<{
        current: string;
        latest: string;
        has_update: boolean;
        release_url: string;
        portable: boolean;
      }>("check_update");
      if (r.has_update) {
        const text = r.portable
          ? t("New version v{latest} available (portable build — download manually)", { latest: r.latest })
          : t("New version v{latest} available (current v{current})", { latest: r.latest, current: r.current });
        showNotice(text, { url: r.release_url, linkLabel: t("Open download page"), ttlMs: 15000 });
      } else {
        showNotice(t("Already up to date (v{current})", { current: r.current }), { ttlMs: 5000 });
      }
    } catch (e) {
      showNotice(t("Update check failed: {err}", { err: String(e) }));
    } finally {
      setCheckingUpdate(false);
    }
  };
  const importWorkspaces = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const r = await invoke<{
        imported: number;
        skipped: number;
        uking_found: boolean;
        dsh_found: boolean;
        errors: string[];
      }>("import_workspaces");
      const sources = [r.uking_found ? "U-King" : null, r.dsh_found ? "DSH" : null].filter(Boolean).join(" + ");
      const message = sources
        ? t("Imported {n} folder(s) from {sources}; {skipped} already present", {
            n: r.imported,
            sources,
            skipped: r.skipped,
          })
        : t("No supported workspace data found");
      showNotice(r.errors.length ? `${message}. ${r.errors.join("; ")}` : message);
      if (r.imported > 0) reloadTasks();
    } catch (e) {
      showNotice(t("Import failed: {err}", { err: String(e) }));
    } finally {
      setImporting(false);
    }
  };

  // 正在重命名的项目 id + 输入框内容。双击名字进入，回车/失焦保存，Esc 取消。
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);

  // 关闭项目 —— 两击确认（和终端标签同款防误触）：第一下变红，2 秒内再点才真关。
  const [pendingClose, setPendingClose] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onDelClick = (id: string) => {
    if (pendingClose === id) {
      if (closeTimer.current) clearTimeout(closeTimer.current);
      setPendingClose(null);
      void removeTask(id);
    } else {
      setPendingClose(id);
      if (closeTimer.current) clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(() => setPendingClose(null), 2000);
    }
  };

  // 折叠态：窄条 —— 只留展开 + 新建项目 + 导入三个图标，把空间全让给终端
  if (collapsed) {
    return (
      <aside className="w-11 shrink-0 flex flex-col items-center gap-1 py-2 border-r border-white/[0.06] bg-bg-1 min-h-0">
        <button
          onClick={toggleCollapsed}
          title={t("Expand project bar")}
          className="w-8 h-8 grid place-items-center rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
        >
          <ChevronsRight size={16} />
        </button>
        <button
          onClick={pickFolder}
          title={t("Open folder…")}
          className="w-8 h-8 grid place-items-center rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]"
        >
          <FolderPlus size={15} />
        </button>
        <button
          onClick={importWorkspaces}
          disabled={importing}
          title={t("Import project folders from U-King and DSH; chat history is not imported")}
          className={
            "w-8 h-8 grid place-items-center rounded text-ink-3 hover:text-ink-0 hover:bg-white/[0.06]" +
            (importing ? " opacity-40" : "")
          }
        >
          <Download size={15} />
        </button>
      </aside>
    );
  }

  return (
    <aside className="relative shrink-0 flex flex-col border-r border-white/[0.06] bg-bg-1 min-h-0 w-60">
      {/* 顶部标题 + 收起按钮 */}
      <div className="px-3 pt-3 pb-1 shrink-0 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
          {t("Projects")}
          {state.tasks.length > 0 && (
            <span className="ml-1.5 font-normal text-ink-5 tabular-nums">
              {isFiltering ? `${visibleTasks.length}/${state.tasks.length}` : state.tasks.length}
            </span>
          )}
        </span>
        <button
          onClick={toggleCollapsed}
          title={t("Collapse project bar (give the space to the terminal)")}
          className="inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-ink-1 hover:bg-white/[0.06]"
        >
          <ChevronsLeft size={14} />
        </button>
      </div>

      {/* 打开文件夹 —— 唯一的新建入口 */}
      <div className="px-2.5 pt-2 pb-1.5 shrink-0">
        <button
          onClick={pickFolder}
          className="w-full inline-flex items-center gap-2 h-8 px-2.5 rounded-card bg-accent/[0.14] text-accent-400 hover:bg-accent/[0.20] text-[12.5px] font-medium"
        >
          <FolderOpen size={14} />
          {t("Open folder…")}
        </button>
      </div>

      {/* 搜索过滤 + 最近使用排序切换 */}
      {state.tasks.length > 0 && (
        <div className="px-2.5 pb-1.5 shrink-0 flex items-center gap-1">
          <div className="relative flex-1 min-w-0">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-4" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                } else if (e.key === "Enter" && visibleTasks.length > 0) {
                  activate(visibleTasks[0].id);
                }
              }}
              placeholder={t("Filter projects…")}
              className="w-full h-7 pl-6 pr-6 rounded-card bg-black/20 border border-white/[0.08] focus:border-accent/50 text-[12px] text-ink-0 placeholder:text-ink-5 outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                title={t("Clear filter")}
                className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-5 h-5 rounded text-ink-4 hover:text-ink-1"
              >
                <X size={11} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={toggleSort}
            title={
              sortMode === "recent"
                ? t("Sorted by recently used (click to restore pinned order)")
                : t("Sort by recently used")
            }
            className={
              "inline-flex items-center justify-center w-7 h-7 rounded-card border shrink-0 transition-colors " +
              (sortMode === "recent"
                ? "bg-accent/[0.16] border-accent/40 text-accent-400"
                : "bg-black/20 border-white/[0.08] text-ink-4 hover:text-ink-1 hover:bg-white/[0.05]")
            }
          >
            <Clock size={12} />
          </button>
        </div>
      )}

      {/* 项目列表 */}
      <div className="flex-1 overflow-y-auto py-1 min-h-0">
        {state.tasks.length === 0 ? (
          <div className="px-3 py-6 text-center text-ink-4 text-[12px] leading-relaxed">
            {t("No projects yet.")}
            <br />
            {t('Click "Open folder…" to add one.')}
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="px-3 py-6 text-center text-ink-4 text-[12px]">{t("No matching projects")}</div>
        ) : (
          visibleTasks.map((task, taskIndex) => {
            const on = state.activeId === task.id;
            return (
              <div
                key={task.id}
                onClick={() => activate(task.id)}
                className={
                  "group flex items-center gap-2 mx-1.5 mb-0.5 pl-2.5 pr-1 py-1.5 rounded-card cursor-pointer select-none " +
                  (on ? "bg-accent/[0.10]" : "hover:bg-white/[0.03]")
                }
                title={task.dir}
              >
                {renaming?.id === task.id ? (
                  <input
                    autoFocus
                    value={renaming.text}
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => setRenaming({ id: task.id, text: e.target.value })}
                    onBlur={() => {
                      void renameTask(task.id, renaming.text);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void renameTask(task.id, renaming.text);
                        setRenaming(null);
                      } else if (e.key === "Escape") {
                        setRenaming(null);
                      }
                    }}
                    className="flex-1 min-w-0 h-5 px-1 rounded bg-black/20 border border-accent/50 text-[12.5px] text-ink-0 outline-none"
                  />
                ) : (
                  <span
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setRenaming({ id: task.id, text: task.name });
                    }}
                    title={t("Double-click to rename")}
                    className={"flex-1 min-w-0 truncate text-[12.5px] " + (on ? "text-ink-0" : "text-ink-1")}
                  >
                    {task.name}
                  </span>
                )}
                {canReorder && taskIndex > 0 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      reorderTasks([task.id, ...state.tasks.filter((item) => item.id !== task.id).map((item) => item.id)]);
                    }}
                    className="inline-flex items-center justify-center w-5 h-5 rounded shrink-0 opacity-0 group-hover:opacity-100 text-ink-4 hover:text-accent-300 hover:bg-white/[0.08]"
                    title={t("Move project to the top")}
                    aria-label={t("Move project to the top")}
                  >
                    <ArrowUp size={12} />
                  </button>
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelClick(task.id);
                  }}
                  className={
                    "inline-flex items-center justify-center w-5 h-5 rounded shrink-0 transition-all " +
                    (pendingClose === task.id
                      ? "opacity-100 bg-danger-500/90 text-white"
                      : "opacity-0 group-hover:opacity-100 text-ink-4 hover:text-ink-1 hover:bg-white/[0.08]")
                  }
                  title={
                    pendingClose === task.id
                      ? t("Click again to confirm close")
                      : t("Close project (ends its terminal sessions; the folder on disk is untouched)")
                  }
                >
                  ✕
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* 就地提示（导入结果 / 手动检查更新结果） */}
      {notice && (
        <div className="mx-1.5 mb-1 px-2.5 py-1.5 rounded-card bg-white/[0.06] text-[11px] leading-relaxed text-ink-2 shrink-0 flex flex-col gap-1">
          <span>{notice.text}</span>
          {notice.url && (
            <button
              type="button"
              onClick={() => invoke("open_url", { url: notice.url }).catch(() => {})}
              className="self-start text-[11px] text-accent-400 hover:underline"
            >
              {notice.linkLabel ?? notice.url} →
            </button>
          )}
        </div>
      )}

      {/* 底部：导入工作区 + 版本号（点击手动检查更新，绝不后台静默联网） */}
      <div className="px-2.5 py-2 border-t border-white/[0.06] shrink-0 flex items-center justify-between">
        <button
          onClick={importWorkspaces}
          disabled={importing}
          title={t("Import project folders from U-King and DSH; chat history is not imported")}
          className={
            "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded text-ink-5 hover:text-ink-2 hover:bg-white/[0.05]" +
            (importing ? " opacity-40" : "")
          }
        >
          <Download size={11} />
          {importing ? t("Importing…") : t("Import workspaces")}
        </button>
        <button
          type="button"
          onClick={checkUpdate}
          disabled={checkingUpdate}
          className={
            "text-[10px] font-mono text-ink-5 hover:text-ink-2 px-1.5 py-0.5 rounded bg-white/[0.04] hover:bg-white/[0.08] transition-colors" +
            (checkingUpdate ? " opacity-50" : "")
          }
          title={t("Check for updates (manual only; no background network requests)")}
        >
          {checkingUpdate ? t("Checking…") : `v${__APP_VERSION__}`}
        </button>
      </div>
    </aside>
  );
}
