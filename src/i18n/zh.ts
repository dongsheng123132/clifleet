/**
 * 中文字典 —— `{英文原文: 中文译文}`。
 * 键是组件里 `t("...")` 的英文原文（英文即 key）；未收录的串回退英文，可增量补。
 */

export const ZH: Record<string, string> = {
  // —— 主区 / 空态引导（CliFleet）——
  "Open a folder to get started": "打开一个文件夹，开始干活",
  "Pick a folder — it becomes a project, and the main area is a real terminal\nwhere you can run claude / codex / any CLI.":
    "选一个文件夹作为项目 —— 主区是真实终端，直接跑 claude / codex 等任意 CLI。",
  "Select a project folder": "选择项目文件夹",

  // —— 会话栏（SessionList）——
  "Projects": "项目",
  "Collapse project bar (give the space to the terminal)": "收起项目栏（把空间让给终端）",
  "Expand project bar": "展开项目栏",
  "Open folder…": "打开文件夹…",
  "Filter projects…": "搜索项目名或路径…",
  "Clear filter": "清空筛选",
  "Sort by recently used": "按最近使用排序",
  "Sorted by recently used (click to restore pinned order)": "当前按最近使用排序（点击切回手动置顶顺序）",
  "No matching projects": "没有匹配的项目",
  "No projects yet.": "还没有项目。",
  'Click "Open folder…" to add one.': '点「打开文件夹…」添加一个。',
  "Double-click to rename": "双击可重命名",
  "Close project (ends its terminal sessions; the folder on disk is untouched)":
    "关闭项目（会结束其中的终端会话；磁盘上的文件夹不动）",
  "Move project to the top": "移到最上面",
  "CliFleet version": "CliFleet 版本",
  "Check for updates (manual only; no background network requests)": "手动检查新版本（仅点击时请求一次，无后台联网）",
  "Checking…": "检查中…",
  "Already up to date (v{current})": "已是最新版本（v{current}）",
  "New version v{latest} available (current v{current})": "发现新版本 v{latest}（当前 v{current}）",
  "New version v{latest} available (portable build — download manually)": "发现新版本 v{latest}（绿色版不自动覆盖，请手动下载替换）",
  "Open download page": "打开下载页",
  "Update check failed: {err}": "检查更新失败: {err}",
  "Import workspaces": "导入工作区",
  "Importing…": "导入中…",
  "Import project folders from U-King and DSH; chat history is not imported":
    "从 U-King 和 DSH 导入项目文件夹；不导入对话记录",
  "Imported {n} folder(s) from {sources}; {skipped} already present":
    "已从 {sources} 导入 {n} 个文件夹；{skipped} 个已存在",
  "No supported workspace data found": "未找到可导入的 U-King 或 DSH 工作区数据",
  "Import failed: {err}": "导入失败: {err}",

  // —— 终端面板（TermPanel）——
  "Click again to confirm close": "再点一次确认关闭",
  "Close this terminal": "关闭此终端",
  "New terminal tab": "新建终端标签",
  "New output in this tab": "此标签有新输出",
  "This tab is waiting for you (terminal bell)": "此标签在等你（终端响铃）",
  "Process exited — click restart or press Enter in terminal": "进程已退出 — 点击重开或在终端内按回车重启",
  "Restart terminal": "重启终端",
  "Search in terminal ({shortcut})": "在终端内搜索（{shortcut}）",
  "Find in terminal…": "搜索终端内容…",
  "Match case": "区分大小写",
  "Use regular expression": "使用正则表达式",
  "Previous match (Shift+Enter)": "上一个匹配（Shift+Enter）",
  "Next match (Enter)": "下一个匹配（Enter）",
  "Close search (Esc)": "关闭搜索（Esc）",
  "Drop to insert the path into the command line": "松手把路径插入命令行",
  "Decrease font size (Ctrl -)": "减小字体（Ctrl -）",
  "Increase font size (Ctrl +)": "增大字体（Ctrl +）",
  "Current font size": "当前字号",
  "Reset terminal (Ctrl+Shift+R): clears mouse garbage, screen artifacts, and lost-cursor states left behind when claude/codex-style TUIs crash":
    "重置终端（Ctrl+Shift+R）：清掉 claude/codex 这类 TUI 崩溃后残留的鼠标垃圾、屏幕残影和光标丢失",
  "Run in terminal: {cmd}": "在终端中运行: {cmd}",
  "Run in terminal: {cmd} (right-click to remove)": "在终端中运行: {cmd}（右键可删除）",
  "Click again to remove this quick command": "再点一次确认删除该快捷词",
  "Add a quick command": "添加快捷词",
  "Name (e.g. claude)": "名字（如 claude）",
  "Command (e.g. claude --continue)": "命令（如 claude --continue）",
  "Save": "保存",
  "Cancel": "取消",

  // —— 项目顶栏（ProjectView）——
  "Click to copy the folder path": "点击复制文件夹路径",
  "Copied!": "已复制！",
  "Open folder in file explorer": "在资源管理器中打开文件夹",

  // —— 标题栏（App）——
  "Open the GitHub repository": "打开 GitHub 仓库",
  "Open the pull request page on GitHub": "打开 GitHub 的 PR 页面（提功能 / 报问题）",
};
