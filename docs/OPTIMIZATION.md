# CliFleet 优化路线图与落地记录

> 定位护城河：极简、纯本地、免安装绿色、零版本税的终端工作台。**不做编排、不做后台常驻、不做静默联网**。

## 一、对外口径校验（必须准确）

1. **包体积**：macOS `.app` ~2.6MB、Windows 绿色包 ~1.5MB（复用系统 WebView2）；Linux AppImage ~80MB（含打包运行库）。对外按平台分写，不泛化。
2. **数据存储**：任务列表落 `tasks.json`，用户偏好（语言、侧栏折叠/排序、字号、快捷词、标签布局）落 `prefs.json`，本地日志落 `logs/`。便携模式下全部收敛到 `portable-data/`，WebView 缓存（Windows/Linux）收敛到 `portable-data/webview-data/`，不再把路径与偏好写入宿主机 `localStorage`。
3. **环境变量**：子进程只追加兜底 `PATH`、设 `TERM=xterm-256color`、规范化 `NO_PROXY` 中 `[::1]`、macOS 缺失 locale 时补 UTF-8 `LANG`、并移除继承的 `NO_COLOR`。不注入任何模型、API Key 或代理地址。

## 二、优先级清单

### P0 — 承诺与信任底线

- [x] **便携无痕收口**：
  - 5 份前端偏好全部从 `localStorage` 迁移到 Rust 侧 `app_home()/prefs.json`（原子写盘 + 防超时覆写；安装版与 macOS 首次启动自动迁移并清理旧 key；便携版切入独立 `webview-data/` 后不再读写宿主机旧目录，0.7 便携老用户可手动删旧宿主机目录）。
  - 便携模式主窗口通过 Tauri `WebviewWindowBuilder::data_directory` 重定向到 `portable-data/webview-data/`（Windows / Linux）。
  - 剪贴板粘贴图片在便携模式落 `portable-data/tmp-paste/`，退出时清理本进程临时图片并回收空目录。
- [x] **CI 硬门禁**（`.github/workflows/release.yml`）：
  - 四平台构建前执行 `cargo test --manifest-path src-tauri/Cargo.toml --locked`。
  - `pnpm tauri build` 透传 `-- --locked` 锁定 Cargo 依赖树。
  - 移除 `Headless self-tests` 的 `continue-on-error: true`。
- [ ] **macOS 公证（Notarization）**：接入 Apple Developer 签名证书与 `notarytool`，验收 `spctl -a -vvv /Applications/CliFleet.app` 返回 `accepted`（需在 GitHub Secrets 配置证书与凭据）。

### P1 — 每天摸得到的手感

- [x] **终端四小件**：
  - **OSC 窗口标题**：`term.onTitleChange` 同步更新标签名，过长自动截断、悬停看全称。
  - **PTY 退出态与一键重开**：后端 `term_open` 新增 `on_exit` Channel 感知 EOF 与退出码；标签标灰可一击关闭或按 Enter / 点重开按钮原地复活。
  - **终端内搜索**：接入 `@xterm/addon-search`，macOS `⌘F` / Windows & Linux `Ctrl+Shift+F` 呼出浮动搜索条（增量高亮、命中计数、`Aa` / `.*` 开关、上下跳转）。
  - **可点链接**：接入 `@xterm/addon-web-links`，点击 URL 走后端 `open_url` 白名单（仅 `http(s)`）在系统默认浏览器打开。
- [x] **单活跃 WebGL 租借**：全局模块级租借，同一时刻全应用最多 1 个可见激活终端持有 `WebglAddon`，切走即 `dispose()`，杜绝多项目/多标签轮切触发 `contextlost`。
- [x] **项目列表搜索 + 最近使用**：侧栏支持按名称/路径实时过滤（`Enter` 直达、`Esc` 清空）及「默认置顶 / 最近使用」排序切换；切换项目静默刷新 `last_opened_at`。
- [x] **手动「检查新版本」**：新增 `src-tauri/src/update.rs::check_update`（复用系统 `curl`，优先国内 `version.json` 回退 GitHub API，零新依赖、零后台静默请求）；点击侧栏底部版本号触发，绿色版仅给下载链接不覆写 exe。

### P2 — 分发与发现

- [x] 官网对比页（`site/compare.html`）补 T3 Code 对比列与结论，并同步修正全站/README 体积与便携无痕口径。
- [ ] 上架 `winget`、`Homebrew Cask`、`Scoop`。
- [ ] 首次启动可选环境体检（本地检测 `claude` / `codex` / `opencode` 是否在 PATH 及版本，零写入）。

## 三、明确不做（守住定位）

- 分屏（1.0 前不引入布局复杂度）。
- 常驻 daemon / 关窗后台保活 / 托盘常驻（破坏「拔盘即走」）。
- 解析 CLI 输出做审批/状态机（隐性编排，背版本税）。
- 启动静默联网或后台定时轮询。
- 内嵌 git 状态轮询（避免抢 `.git/index.lock`）。
