//! 用户偏好持久化 —— 落在 `app_home()/prefs.json`，替代 WebView localStorage。
//!
//! 为什么要迁出 localStorage：
//! 绿色/U 盘模式（`portable-data/`）承诺「数据跟程序走、不在宿主机留痕」。
//! 若把标签布局（含项目路径）、字号、快捷词、侧栏折叠、语言存在 WebView localStorage，
//! 拔走 U 盘后宿主机 `%LOCALAPPDATA%` / `~/Library/WebKit` 会留下项目路径，换机也带不走设置。
//! 全部收敛到 `app_home()/prefs.json` 后：普通版在 `~/.clifleet/prefs.json`，便携版在
//! `portable-data/prefs.json`，换机 100% 还原、宿主机零残留。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const PREFS_VERSION: u32 = 1;
const MIN_FONT_SIZE: u32 = 9;
const MAX_FONT_SIZE: u32 = 28;
const MAX_TABS_PER_PROJECT: u32 = 8;

fn default_version() -> u32 {
    PREFS_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickTool {
    pub label: String,
    pub cmd: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TabRecord {
    pub count: u32,
    pub active: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Prefs {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_collapsed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_sort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub term_font_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quick_tools: Option<Vec<QuickTool>>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub term_tabs: HashMap<String, TabRecord>,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            version: PREFS_VERSION,
            lang: None,
            sidebar_collapsed: None,
            sidebar_sort: None,
            term_font_size: None,
            quick_tools: None,
            term_tabs: HashMap::new(),
        }
    }
}

fn io_lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(()))
}

fn prefs_path() -> PathBuf {
    crate::paths::app_home().join("prefs.json")
}

/// 裁剪并校验偏好字段，防止损坏数据撑爆标签数或写入非法值。
fn sanitize(mut p: Prefs) -> Prefs {
    p.version = PREFS_VERSION;
    p.lang = p.lang.filter(|l| l == "zh" || l == "en");
    p.sidebar_sort = p.sidebar_sort.filter(|s| s == "default" || s == "recent");
    p.term_font_size = p
        .term_font_size
        .map(|sz| sz.clamp(MIN_FONT_SIZE, MAX_FONT_SIZE));
    p.quick_tools = p.quick_tools.map(|list| {
        list.into_iter()
            .filter_map(|q| {
                let label: String = q.label.trim().chars().take(24).collect();
                let cmd: String = q.cmd.trim().chars().take(200).collect();
                if label.is_empty() || cmd.is_empty() {
                    None
                } else {
                    Some(QuickTool { label, cmd })
                }
            })
            .collect()
    });
    p.term_tabs = p
        .term_tabs
        .into_iter()
        .filter_map(|(k, rec)| {
            let key = k.trim().to_string();
            if key.is_empty() {
                return None;
            }
            let count = rec.count.clamp(1, MAX_TABS_PER_PROJECT);
            let active = rec.active.min(count.saturating_sub(1));
            Some((key, TabRecord { count, active }))
        })
        .collect();
    p
}

fn read_from(path: &Path) -> Prefs {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Prefs>(&s).ok())
        .map(sanitize)
        .unwrap_or_default()
}

/// 原子写盘：先写同目录临时文件再 rename，避免 U 盘写到一半断电/热拔导致 prefs.json 截断。
fn write_to(path: &Path, prefs: &Prefs) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let clean = sanitize(prefs.clone());
    let json = serde_json::to_string_pretty(&clean).map_err(|e| format!("序列化偏好失败: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    std::fs::write(&tmp, &json).map_err(|e| format!("写入 prefs 临时文件失败: {e}"))?;
    if std::fs::rename(&tmp, path).is_err() {
        // Windows 上 rename 覆写已有文件偶尔因杀软占用失败：直接覆写兜底并清理临时文件。
        let res = std::fs::write(path, &json).map_err(|e| format!("写入 prefs.json 失败: {e}"));
        let _ = std::fs::remove_file(&tmp);
        return res;
    }
    Ok(())
}

/// 放阻塞线程池读取，避免 U 盘冷启动或杀软扫描时阻塞 Tauri 主线程建窗。
#[tauri::command]
pub async fn get_prefs() -> Prefs {
    tauri::async_runtime::spawn_blocking(|| {
        let _g = io_lock().lock().unwrap_or_else(|p| p.into_inner());
        read_from(&prefs_path())
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn save_prefs(prefs: Prefs) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _g = io_lock().lock().unwrap_or_else(|p| p.into_inner());
        write_to(&prefs_path(), &prefs)
    })
    .await
    .map_err(|e| format!("保存偏好任务异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_sanitize_bounds() {
        let dir = std::env::temp_dir().join(format!("clifleet-prefs-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("prefs.json");

        // 缺失文件回退默认
        assert_eq!(read_from(&file), Prefs::default());

        let mut tabs = HashMap::new();
        tabs.insert(
            "/tmp/proj".into(),
            TabRecord {
                count: 999,
                active: 500,
            },
        );
        tabs.insert("".into(), TabRecord { count: 2, active: 0 });

        let raw = Prefs {
            version: 0,
            lang: Some("zh".into()),
            sidebar_collapsed: Some(true),
            sidebar_sort: Some("invalid".into()),
            term_font_size: Some(999),
            quick_tools: Some(vec![
                QuickTool {
                    label: " claude ".into(),
                    cmd: " claude --continue ".into(),
                },
                QuickTool {
                    label: "   ".into(),
                    cmd: "noop".into(),
                },
            ]),
            term_tabs: tabs,
        };

        write_to(&file, &raw).expect("write prefs");
        let loaded = read_from(&file);
        assert_eq!(loaded.version, PREFS_VERSION);
        assert_eq!(loaded.lang.as_deref(), Some("zh"));
        assert_eq!(loaded.sidebar_collapsed, Some(true));
        assert_eq!(loaded.sidebar_sort, None);
        assert_eq!(loaded.term_font_size, Some(MAX_FONT_SIZE));
        assert_eq!(
            loaded.quick_tools,
            Some(vec![QuickTool {
                label: "claude".into(),
                cmd: "claude --continue".into(),
            }])
        );
        assert_eq!(
            loaded.term_tabs.get("/tmp/proj"),
            Some(&TabRecord {
                count: MAX_TABS_PER_PROJECT,
                active: MAX_TABS_PER_PROJECT - 1,
            })
        );
        assert!(!loaded.term_tabs.contains_key(""));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupted_json_falls_back_to_default() {
        let dir = std::env::temp_dir().join(format!("clifleet-prefs-bad-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("prefs.json");
        std::fs::write(&file, "{not valid json").unwrap();
        assert_eq!(read_from(&file), Prefs::default());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
