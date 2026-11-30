//! CliFleet —— 极简的「基于文件夹的 CLI 终端工作台」（Tauri 入口）。
//!
//! 只做三件事：选文件夹、最近项目列表、每个项目多终端标签。
//! 不做模型配置 / API Key / 端点 / 文件预览 / 浏览器 / 对话流 —— 那些都归 claude、codex
//! 等 CLI 自己管；本工作台的终端完整继承用户已配置的环境，不注入任何模型/代理变量。
//!
//! 模块分工：
//! - `paths`   子进程 PATH 注入（唯一真相源）
//! - `term`    应用内 PTY 终端（portable_pty）
//! - `tasks`   项目/任务持久化（~/.clifleet/tasks.json）
//! - `logs`    本地 bug 收集（纯本地，无上报）
//!
//! 暴露给前端的 command 见底部 `invoke_handler`。

mod logs;
mod paths;
mod prefs;
mod tasks;
mod term;
mod update;
mod webview2;

use serde::Serialize;

/// 启动时探测到的环境信息（前端用）。
#[derive(Debug, Clone, Serialize)]
struct AppEnv {
    /// 平台（windows / macos / linux）
    platform: String,
    /// 用户主目录（`--open-dir` 之外的回落 cwd 用）
    home_dir: String,
    /// 命令行 `--open-dir` 透传进来的目录（CLI 集成预留），无则空
    opened_dir: Option<String>,
}

#[tauri::command]
fn get_env() -> AppEnv {
    AppEnv {
        platform: std::env::consts::OS.to_string(),
        home_dir: paths::home_dir(),
        opened_dir: parse_open_dir_arg(),
    }
}

/// 读系统剪贴板文本。WebView2 的 navigator.clipboard 在 xterm 焦点下常被拒，
/// 改走 Rust 直读，终端粘贴 100% 可靠。读不到（无文本/空）返回空串。
#[tauri::command]
fn clipboard_read() -> Result<String, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    Ok(cb.get_text().unwrap_or_default())
}

/// 清掉 clifleet-paste 里超过 24h 的临时图片，防长期使用临时目录无界膨胀。
/// 只删 mtime > TTL 的（保留最近 24h 内刚粘贴、CLI 可能还没读完的），不误伤其它进程文件。
/// 幂等、失败静默——清理是尽力而为，不阻塞粘贴主流程。
fn cleanup_stale_paste_images(dir: &std::path::Path) {
    use std::time::{Duration, SystemTime};
    if !dir.is_dir() {
        return;
    }
    let cutoff = SystemTime::now() - Duration::from_secs(24 * 60 * 60);
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() {
                continue;
            }
            let stale = meta
                .modified()
                .map(|m| m < cutoff)
                .unwrap_or(false);
            if stale {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// 清掉本进程写出的临时粘贴图片（退出时调用，便携模式下同时顺手删空目录）。
/// 只删 `image-<pid>-*.png`，不误伤并发运行的其他 CliFleet 实例。幂等、失败静默。
fn cleanup_own_paste_images(dir: &std::path::Path, pid: u32, remove_if_empty: bool) {
    if !dir.is_dir() {
        return;
    }
    let prefix = format!("image-{pid}-");
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let name = entry.file_name();
            let s = name.to_string_lossy();
            if s.starts_with(&prefix) && s.ends_with(".png") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    if remove_if_empty {
        let _ = std::fs::remove_dir(dir);
    }
}

fn cleanup_on_exit() {
    term::close_all();
    cleanup_own_paste_images(
        &paths::paste_image_dir(),
        std::process::id(),
        paths::is_portable(),
    );
}

/// 把系统剪贴板图片写成临时 PNG，返回文件路径供交互式 CLI 读取。
/// 终端协议没有通用的「把剪贴板位图作为附件」通道，因此采用可跨 CLI 使用的本地文件路径。
#[tauri::command]
fn clipboard_read_image() -> Result<String, String> {
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_IMAGE: AtomicU64 = AtomicU64::new(0);
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let image = cb.get_image().map_err(|e| e.to_string())?;
    if image.width == 0 || image.height == 0 {
        return Err("剪贴板图片为空".into());
    }

    let dir = paths::paste_image_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    cleanup_stale_paste_images(&dir); // 每次粘贴顺带清一次 >24h 的旧图，防临时目录无界膨胀
    let id = NEXT_IMAGE.fetch_add(1, Ordering::Relaxed);
    let path = dir.join(format!("image-{}-{id}.png", std::process::id()));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut encoder = png::Encoder::new(file, image.width as u32, image.height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(&image.bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// 写系统剪贴板文本（终端选区复制用）。
#[tauri::command]
fn clipboard_write(text: String) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    cb.set_text(text).map_err(|e| e.to_string())
}

/// 在系统文件管理器里打开文件夹（项目路径栏的「打开」按钮）。
/// 不做任何注入，就是资源管理器原样打开。
#[tauri::command]
fn reveal_dir(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// 用系统默认浏览器打开一个链接（顶栏 GitHub / PR 入口）。
///
/// 只放行 http(s)：这个 command 只服务「点一下去 GitHub」，不是任意程序启动器，
/// 别让它变成 `file://` 或 `cmd:` 的跳板。
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only http(s) URLs are allowed".into());
    }
    #[cfg(windows)]
    {
        // cmd /C start：第一个空参数是窗口标题占位，否则 start 会把带引号的 url 当标题
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

// ============================================================
// 辅助
// ============================================================

/// 解析命令行 `--open-dir <path>`（CLI / 右键集成预留）。
fn parse_open_dir_arg() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--open-dir" {
            if let Some(p) = it.next() {
                if !p.is_empty() {
                    return Some(p.clone());
                }
            }
        }
    }
    None
}

// ============================================================
// 入口
// ============================================================

pub fn run() {
    // 先装 panic 钩子：之后任何线程 panic 都先落盘再 abort（panic=abort 下也有据可查）
    logs::install_panic_hook();

    let args: Vec<String> = std::env::args().collect();

    // 终端无头验证：clifleet --term-test "<cmd>"（验证 PTY + PATH 注入，不依赖 GUI）
    if let Some(i) = args.iter().position(|a| a == "--term-test") {
        let cmd = args.get(i + 1).cloned().unwrap_or_else(|| "node --version".into());
        match term::headless_run(&cmd, 8000) {
            Ok(out) => {
                println!("{out}");
                std::process::exit(0);
            }
            Err(e) => {
                eprintln!("term-test 失败: {e}");
                std::process::exit(1);
            }
        }
    }

    // 崩溃-清理自检：clifleet --term-kill-test（验证关闭会话杀整棵进程树、不留孤儿）。
    // 三平台都有；B 组 FAIL 退出码 1，CI / 脚本可直接判。
    if args.iter().any(|a| a == "--term-kill-test") {
        let (report, pass) = term::headless_kill_test();
        println!("{report}");
        std::process::exit(if pass { 0 } else { 1 });
    }

    // 绿色版不带 NSIS 安装器，不能依赖 installer 的 WebView2 bootstrapper。必须在
    // Builder 创建窗口前用原生窗口处理，否则缺运行库时会留下「进程还在、界面没了」的空壳。
    #[cfg(windows)]
    if !matches!(webview2::ensure(), webview2::Outcome::Ready | webview2::Outcome::Installed) {
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            // 主窗口改为 setup 中按配置创建：便携模式下把 WebView 用户数据目录重定向到
            // portable-data/webview-data，避免在宿主机 %LOCALAPPDATA% / ~/.local/share 留痕。
            let win_cfg = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or("tauri.conf.json 缺少 main 窗口配置")?;
            #[allow(unused_mut)]
            let mut builder = tauri::WebviewWindowBuilder::from_config(app, &win_cfg)?;
            #[cfg(not(target_os = "macos"))]
            if let Some(dir) = paths::portable_webview_dir() {
                let _ = std::fs::create_dir_all(&dir);
                builder = builder.data_directory(dir);
            }
            let w = builder.build()?;
            let _ = w.show();
            let _ = w.set_focus();
            Ok(())
        })
        .on_window_event(|window, event| {
            // 窗口退出（含点 × 关闭）时杀光所有 PTY 进程树 + 清本进程临时贴图。
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    cleanup_on_exit();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_env,
            clipboard_read,
            clipboard_read_image,
            clipboard_write,
            reveal_dir,
            open_url,
            term::term_open,
            term::term_write,
            term::term_resize,
            term::term_close,
            tasks::list_tasks,
            tasks::upsert_task,
            tasks::remove_task,
            tasks::reorder_tasks,
            tasks::touch_task,
            tasks::import_workspaces,
            prefs::get_prefs,
            prefs::save_prefs,
            update::check_update,
            logs::app_log,
        ])
        .build(tauri::generate_context!())
        .expect("启动 CliFleet 失败")
        .run(|_app, event| {
            // 事件循环退出（Cmd+Q / 最后一个窗口关掉后的 RunEvent::Exit 等）再兜底一次。
            if let tauri::RunEvent::Exit = event {
                cleanup_on_exit();
            }
        });
}

#[cfg(test)]
mod paste_cleanup_tests {
    use super::cleanup_own_paste_images;

    #[test]
    fn removes_only_own_pid_images_and_prunes_empty_portable_dir() {
        let dir = std::env::temp_dir().join(format!("clifleet-paste-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mine = dir.join("image-4242-0.png");
        let other = dir.join("image-9999-0.png");
        std::fs::write(&mine, b"png").unwrap();
        std::fs::write(&other, b"png").unwrap();

        cleanup_own_paste_images(&dir, 4242, true);
        assert!(!mine.exists());
        assert!(other.exists());
        assert!(dir.is_dir(), "directory with other process file must remain");

        cleanup_own_paste_images(&dir, 9999, true);
        assert!(!other.exists());
        assert!(!dir.exists(), "empty portable paste dir should be pruned");
    }
}
