<div align="center">

![CliFleet — run several AI coding CLIs side by side, one folder at a time](docs/banner.png)

# CliFleet

**Maintainer / Author：He Fangsheng (贺方升 / 贺去病; also known as Dosen) · [hequbing.com](https://www.hequbing.com)**

本项目的官网卡片：[CliFleet](https://www.hequbing.com/#p-opencodex)

**English** · [简体中文](./README.zh.md)

### A ~3 MB native workbench for running several AI coding CLIs side by side — one folder, many agents, all alive.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/dongsheng123132/clifleet)](https://github.com/dongsheng123132/clifleet/releases/latest)
[![Build](https://github.com/dongsheng123132/clifleet/actions/workflows/release.yml/badge.svg)](https://github.com/dongsheng123132/clifleet/actions/workflows/release.yml)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24C8DB.svg)](https://tauri.app)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)

</div>

CliFleet is a minimal folder-based CLI workbench: pick a project folder → the main area **is a real in-app terminal** where you run Claude Code, Codex, opencode, pi, or any CLI → open one tab per agent when you want several running in parallel on the same repo. Everything stays alive — switching projects or tabs never kills your terminal processes.

**Fully local, open-source, no keys, no server.** CliFleet ships no API keys and points at no relay of its own. Model and endpoint configuration lives **inside your own CLIs** (via cc-switch, magpie, or the CLI's own config) — the terminal inherits your environment exactly as-is and never injects model or proxy variables.

![CliFleet — Claude Code in one tab, Codex in another](docs/shots/hero-en.png)

Real screenshot: `claude` in tab 1, `codex` in tab 2, same project folder. Switching tabs does not kill either session.

| ![Codex CLI running inside CliFleet](docs/shots/codex-tab.png) | ![One folder per project](docs/shots/projects.png) |
|---|---|
| Any CLI works — it inherits your environment as-is | One folder = one project; switching projects keeps every terminal alive |

**Website (EN / 中文): <https://clifleet.vercel.app>**

## Why another AI workbench?

Most agent terminals (cmux, CliDeck, Warp, the official Codex app) bundle an agent, an editor or a web dashboard — and several need Node, a browser tab, or a localhost server to run. CliFleet is deliberately **just the shell**:

- **Nothing underneath.** Native Tauri 2 binary (~2–3 MB on macOS/Windows reusing the system WebView; ~80 MB Linux AppImage). No Node runtime, no background server, no `localhost:4000` tab.
- **Truly portable.** Keep `portable-data/` next to the exe and tasks, preferences (`prefs.json`), WebView data (Windows/Linux) and temporary paste images all stay on the USB stick — no admin rights, no installer, cleaned up on exit.
- **It never touches your configuration.** No telemetry, no model or proxy env injection, no rewriting `~/.claude` or your CLI configs. Your agents don't know it's there.

If you want built-in orchestration — multi-agent subagents, structured diffs, optional worktrees, PR review — T3 Code, CliDeck or Conductor already do that well. CliFleet only gives you the window, and stays out of the way.

Honest side-by-side with the neighbours (cmux, T3 Code, Conductor, Claude Squad, Emdash), including where CliFleet loses: **[/compare](https://clifleet.vercel.app/compare)**.

## Highlights

- **🗂️ Folder-based projects + instant search** — one folder per project on the left; filter by name or path in real time (`Enter` to jump, `Esc` to clear) and toggle between pinned order and recently used. Click the path to copy it, or open it in your file explorer.
- **🖥️ Real multi-terminal tabs (single WebGL lease)** — each tab is a real PTY (`portable_pty`) rendered by xterm.js with a single active **WebGL** lease (disposed on tab/project switch, preventing `contextlost`). Switching tabs/projects keeps processes running; closing a terminal **kills the whole child-process tree**.
- **🔎 Everyday terminal essentials** — **OSC window titles** update tabs automatically, **exit state & one-click restart** (`Enter` or click to respawn an exited shell in place), **in-terminal search** (`⌘F` on macOS / `Ctrl+Shift+F` on Windows & Linux), and **clickable `http(s)` links** that open in your system browser.
- **🔔 Knows which tab needs you** — output in a background tab lights a small dot; a terminal bell lights a red dot and bounces the dock / flashes the taskbar when the window is behind. Clicking the tab clears it.
- **🧷 Remembers your layout** — each project reopens with the same tabs and the same active tab (up to 8), stored in `prefs.json` alongside your other preferences. Closing every tab on purpose clears the record.
- **⌨️ Shortcuts that don't fight the shell** — macOS `⌘T` `⌘W` `⌘F` `⌘⇧[` `⌘⇧]` `⌘1…9`; Windows/Linux `Ctrl+Shift+T` `Ctrl+Shift+W` `Ctrl+Shift+F` `Ctrl+Tab` `Ctrl+1…9`. Shell keys (`Ctrl+T`, `Ctrl+W`, `Ctrl+F`, `⌘C`, `Ctrl+Shift+C`…) still reach the PTY.
- **⚡ Works with your CLIs** — PATH fallback dirs (npm global, `~/bin`, homebrew…) are **appended, never prepended**, so your preferred CLI implementations keep priority. `claude` / `codex` just work.
- **⌨️ Terminal that's actually usable** — Ctrl/Cmd+C copy with selection, Ctrl+V / Shift+Insert / right-click paste, select-to-copy, adjustable font (`Ctrl ±`), drag & drop files/folders to insert paths, and a soft reset (`Ctrl+Shift+R`) that clears TUI crash residue without touching your shell.
- **🚀 Custom quick commands & manual update check** — launch your favorite CLIs with one click; click the version badge to check for updates on demand (zero background network requests).
- **🪶 Portable** — ~2–3 MB on macOS/Windows (size-first Rust profile: `opt-level=z` + LTO + strip; ~80 MB Linux AppImage). Data follows the exe (`portable-data/`) or stays in `~/.clifleet`.

## Install

### One line

**Windows** (PowerShell):

```powershell
irm https://u-claw.org.cn/clifleet/install.ps1 | iex
```

**macOS / Linux**:

```sh
curl -fsSL https://u-claw.org.cn/clifleet/install.sh | sh
```

The scripts resolve the latest release, verify `SHA256SUMS.txt`, retry through mirrors when GitHub is slow, and install without touching your system environment.

**Re-run the same command to upgrade** — your project list and settings live in `~/.clifleet` and are kept.

**Portable (green) build** — unzip anywhere, then create a desktop shortcut with one line (no install, no registry, no admin):

```powershell
irm https://u-claw.org.cn/clifleet/shortcut.ps1 | iex
```

Custom folder: download the script and run `powershell -File shortcut.ps1 -Exe "D:\CliFleet\CliFleet.exe"`. Release ZIPs ship `Create-Desktop-Shortcut.cmd` too — just double-click it.
Mirrors: **<https://u-claw.org.cn/clifleet/>** (mainland China, ICP-filed, fast) · <https://clifleet.vercel.app> (overseas). The installer tries the domestic source first and falls back to GitHub automatically.

### Or let your AI agent do it

Paste this into Claude Code / Codex / any agent with shell access:

```
请帮我安装 CliFleet（开源的 AI CLI 多终端工作台），按顺序做：

1. Windows 执行：irm https://u-claw.org.cn/clifleet/install.ps1 | iex
   macOS/Linux 执行：curl -fsSL https://u-claw.org.cn/clifleet/install.sh | sh
2. 上面是国内源（备案域名、直连快）；如果失败，再换 https://clifleet.vercel.app 或 GitHub Releases 重试。
3. 重复执行同一命令即升级，项目列表与设置保留在 ~/.clifleet，不要删除它。
4. 不要修改我的任何模型配置、API Key、代理和环境变量；
   CliFleet 只是终端窗格，claude / codex 等 CLI 的配置保持原样。
```

### Manual

Download from [Releases](https://github.com/dongsheng123132/clifleet/releases/latest):

| Platform | Artifact |
|---|---|
| Windows x64 | `CliFleet-v*-windows-x64-setup.exe` (installer) or `*-portable.zip` (unzip & run) |
| macOS Apple Silicon | `CliFleet-v*-macos-arm64.dmg` |
| macOS Intel | `CliFleet-v*-macos-x86_64.dmg` |
| Linux x64 | `CliFleet-v*-linux-x86_64.AppImage` / `.deb` |

Every release includes `SHA256SUMS.txt` for verification. Builds are currently unsigned (macOS builds are ad-hoc signed only, not notarized) — Windows SmartScreen and macOS Gatekeeper may show a warning on first launch. Free OSS code signing is planned; see [docs/signing.md](docs/signing.md).

On macOS, if the first launch says the developer cannot be verified: System Settings → Privacy & Security → **Open Anyway**, or run `xattr -dr com.apple.quarantine /Applications/CliFleet.app` in Terminal.

Windows needs the WebView2 runtime (bundled with Windows 11 and most Windows 10 machines; the app offers to install it when missing). If the window never appears, update or reinstall the WebView2 runtime first — very old runtimes fail to create the window.

## Quick start

```bash
pnpm install            # install frontend deps
pnpm tauri dev          # dev mode (window + HMR)
pnpm tauri build        # produce exe + installer
```

Headless self-tests (no GUI):

```bash
cargo run -- --term-test "node --version"   # PTY + PATH injection
cargo run -- --term-kill-test               # process-tree cleanup on close
```

## Usage

1. Launch CliFleet.
2. **Open folder…** → pick a project folder → it appears in the project list.
3. Run any CLI in the terminal — `claude`, `codex`, `opencode`, `pi`… or click a quick command. Add your own quick commands with the `+` button (right-click a button to remove it).
4. Open more terminal tabs with `+`; close with the tab's `×` (click twice to confirm).

## Pairs well with U-King

[U-King](https://github.com/dongsheng123132/u-king) is the setup side of the same workflow: it detects and installs the AI CLIs and keeps each tool's endpoint configuration in order. CliFleet is the daily driver — it opens the window, holds the terminals, and gets out of the way. Project lists can be imported straight from a U-King workspace with the bottom-left button.

## Stack

Two layers, no sidecar: **React (WebView) ⟷ Tauri 2 (Rust)**.

## Data locations

Data root (first match wins): `CLIFLEET_HOME` env → `portable-data/` next to the exe (portable/U-Disk) → `~/.clifleet`.

- `<data root>/tasks.json` — project list
- `<data root>/prefs.json` — preferences (language, sidebar state, font size, quick commands, per-project tab layout)
- `<data root>/logs/clifleet.jsonl` — local bug log (purely local, never uploaded)
- `<data root>/webview-data/` & `tmp-paste/` — portable mode only (WebView cache on Windows/Linux and temp paste images cleaned on exit)

Upgrading from v0.5 (formerly OpenCodex)? The old `~/.opencodex` folder and `OPENCODEX_HOME` variable are still honoured; `~/.opencodex` is moved to `~/.clifleet` on first launch.

## License

[MIT](./LICENSE). No bundled keys, billing, activation, or telemetry — a pure local tool.

> "Claude" / "Claude Code" are trademarks of Anthropic; "Codex" is a trademark of OpenAI. Other CLIs (Gemini CLI, Aider, opencode) belong to their respective owners. CliFleet is an independent open-source project, not affiliated with or endorsed by any of them, and only runs the AI CLIs and model endpoints you configure yourself.

<!-- xlink:related -->

## 相关项目

- [U-DSH 便携版](https://github.com/dongsheng123132/u-dsh-deepseek-harness-portable): 解压即用、免安装的 DeepSeek Harness：Windows 与 macOS 同一支盘，会话与配置跟着文件夹走，不写系统盘；内置设备钱包额度，首次启动不需要自己配 Key。
- [Harness Doctor](https://github.com/dongsheng123132/harness-doctor): 只读检查 DSH、Claude Code、Codex 与 OpenClaw 的路径、版本和环境，生成脱敏支持包。
- [AI 优化大师](https://github.com/dongsheng123132/ai-optimize-master): 审计同时安装的多个 AI 工具的技能目录：同名重复、断链引用、过期配置。只读扫描、改动可回滚。

全部项目见[官网项目索引](https://www.hequbing.com/#p-opencodex)。
