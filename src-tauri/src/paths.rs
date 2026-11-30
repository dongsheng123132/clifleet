//! 路径与子进程 PATH 注入 —— CliFleet 子进程 PATH 的唯一真相源。
//!
//! 双击启动（Explorer / Finder）给的 PATH 往往不含 npm 全局目录、homebrew 等
//! （它们一般只写进了 shell profile），导致明明装了 claude/codex 却找不到。
//! 所以子进程 PATH **追加**这几个已知位置兜底——只补不抢，用户自己的 PATH 优先。
//!
//! 纯路径子集 —— 不含任何下载/安装/商业逻辑。

use std::path::{Path, PathBuf};

/// 检测便携/隔离数据目录（不含默认 `$HOME/.clifleet`）。
/// 命中以下任一即视为便携/隔离模式：
/// 1. `CLIFLEET_HOME` / `OPENCODEX_HOME` 环境变量显式指定；
/// 2. exe 旁存在 `portable-data/` 目录（绿色包 / U 盘场景）。
pub fn portable_home() -> Option<PathBuf> {
    for key in ["CLIFLEET_HOME", "OPENCODEX_HOME"] {
        if let Ok(dir) = std::env::var(key) {
            if !dir.trim().is_empty() {
                return Some(PathBuf::from(dir));
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable = dir.join("portable-data");
            if portable.is_dir() {
                return Some(portable);
            }
        }
    }
    None
}

/// 当前是否处于便携/隔离模式。
pub fn is_portable() -> bool {
    portable_home().is_some()
}

/// CliFleet 数据根目录。优先级：
/// 1. `CLIFLEET_HOME` 环境变量（测试/特殊部署显式指定，隔离验证用）；
/// 2. `OPENCODEX_HOME` —— v0.5 及更早的环境变量名，保留兼容，老脚本/自检不受改名影响；
/// 3. exe 旁的 `portable-data/`（绿色包/U 盘场景：数据跟着程序走，不留痕在本机）；
/// 4. `$HOME/.clifleet`（默认安装形态；首次启动把旧的 `~/.opencodex` 整体迁移过来）。
/// 任务列表、偏好设置、日志落在这里。
pub fn app_home() -> PathBuf {
    if let Some(dir) = portable_home() {
        return dir;
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    let current = Path::new(&home).join(".clifleet");
    let legacy = Path::new(&home).join(".opencodex");
    migrate_legacy_home(&current, &legacy);
    current
}

/// 便携模式下的 WebView 用户数据目录；非便携模式返回 None（沿用系统默认目录）。
/// Windows（WebView2）与 Linux（WebKitGTK）通过 Tauri `data_directory` 绑定到这里，
/// 确保拔走 U 盘后宿主机 `%LOCALAPPDATA%` / `~/.local/share` 零残留。
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn portable_webview_dir() -> Option<PathBuf> {
    portable_home().map(|home| home.join("webview-data"))
}

/// 剪贴板粘贴图片的落盘目录：便携模式落在 `portable-data/tmp-paste`（退出即清），
/// 安装模式落在系统临时目录 `clifleet-paste`（退出清本进程图 + 24h TTL 兜底）。
pub fn paste_image_dir() -> PathBuf {
    resolve_paste_image_dir(portable_home().as_deref(), &std::env::temp_dir())
}

fn resolve_paste_image_dir(portable: Option<&Path>, temp_dir: &Path) -> PathBuf {
    match portable {
        Some(home) => home.join("tmp-paste"),
        None => temp_dir.join("clifleet-paste"),
    }
}

/// 一次性迁移旧数据目录：`~/.opencodex` → `~/.clifleet`。
///
/// 只在「新目录还不存在、旧目录确实在」时执行，失败静默放弃 ——
/// 迁移失败也不该挡住启动：新版本会用自己的空目录，旧数据原样留在原处不丢。
fn migrate_legacy_home(current: &Path, legacy: &Path) {
    if current.exists() || !legacy.is_dir() {
        return;
    }
    let _ = std::fs::rename(legacy, current);
}

/// 用户主目录（终端默认 cwd）。
pub fn home_dir() -> String {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into())
}

/// 子进程 PATH 应前置的已知工具目录（顺序即优先级）。
pub fn search_paths() -> Vec<PathBuf> {
    let mut v = Vec::new();
    #[cfg(windows)]
    {
        // npm 默认全局 prefix，claude.cmd / codex.cmd 在这
        if let Ok(appdata) = std::env::var("APPDATA") {
            let npm = Path::new(&appdata).join("npm");
            if npm.exists() {
                v.push(npm);
            }
        }
        // 用户常把 CLI 手动放进 ~/bin、~/.local/bin
        if let Ok(home) = std::env::var("USERPROFILE") {
            for sub in ["bin", ".local/bin"] {
                let p = Path::new(&home).join(sub);
                if p.exists() {
                    v.push(p);
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        // macOS：Finder 启动的 app PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin
        for d in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let p = PathBuf::from(d);
            if p.exists() {
                v.push(p);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            for sub in [".npm-global/bin", ".local/bin"] {
                let p = Path::new(&home).join(sub);
                if p.exists() {
                    v.push(p);
                }
            }
        }
    }
    v
}

/// 把 `search_paths` 拼进子进程 `PATH` 的字符串。
///
/// **追加而不是前置**：这些目录只是「PATH 很瘦时的兜底查找」，不能抢用户自己的优先级。
/// （前置过的教训：机器上同时存在能用的 `~/.uking/runtime/node/claude` 和坏掉的
/// npm shim，前置 npm 全局目录后反而先命中坏 shim，把好 CLI 挤到后面。）
/// 已经在 PATH 里的目录跳过，不打乱原有顺序。
pub fn path_prefix() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let old = std::env::var("PATH").unwrap_or_default();
    let existing: Vec<String> = old
        .split(sep)
        .map(|s| s.trim_end_matches(['/', '\\']).to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let extra: Vec<String> = search_paths()
        .iter()
        .filter(|d| {
            let key = d.display().to_string().trim_end_matches(['/', '\\']).to_lowercase();
            !key.is_empty() && !existing.contains(&key)
        })
        .map(|d| d.display().to_string())
        .collect();
    if extra.is_empty() {
        old
    } else if old.is_empty() {
        extra.join(sep)
    } else {
        format!("{old}{sep}{}", extra.join(sep))
    }
}

#[cfg(test)]
mod tests {
    use super::resolve_paste_image_dir;
    use std::path::Path;

    #[test]
    fn paste_dir_stays_inside_portable_home_when_portable() {
        let p = resolve_paste_image_dir(Some(Path::new("/usb/portable-data")), Path::new("/tmp"));
        assert_eq!(p, Path::new("/usb/portable-data/tmp-paste"));
    }

    #[test]
    fn paste_dir_uses_system_temp_when_installed() {
        let p = resolve_paste_image_dir(None, Path::new("/tmp"));
        assert_eq!(p, Path::new("/tmp/clifleet-paste"));
    }
}
