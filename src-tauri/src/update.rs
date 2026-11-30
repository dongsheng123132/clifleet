//! 手动「检查新版本」—— 仅在用户主动点击时发起单次请求，零后台轮询、零静默联网。
//!
//! 零额外 HTTP crate 依赖（守体积红线）：复用系统自带 `curl` / `curl.exe`（8s 超时），
//! 优先读国内镜像 `version.json`，失败自动回退 GitHub Releases API。
//! 绿色/便携版只返回下载页链接，不自动覆写 exe（守「不留痕」承诺）。

use serde::Serialize;

const DOMESTIC_VERSION_URL: &str = "https://u-claw.org.cn/clifleet/version.json";
const GITHUB_LATEST_API: &str = "https://api.github.com/repos/dongsheng123132/clifleet/releases/latest";
const DOMESTIC_DOWNLOAD_URL: &str = "https://u-claw.org.cn/clifleet/";
const GITHUB_RELEASES_URL: &str = "https://github.com/dongsheng123132/clifleet/releases/latest";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheck {
    pub current: String,
    pub latest: String,
    pub has_update: bool,
    pub release_url: String,
    pub portable: bool,
}

/// 去掉前导 `v`/`V`，提取 `major.minor.patch` 三段数字做比较。
fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_semver(latest), parse_semver(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

/// 解析国内 `version.json`（含 `tag`/`version`）或 GitHub API（含 `tag_name`/`html_url`）。
fn parse_version_payload(body: &str, fallback_url: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let raw_ver = v
        .get("tag_name")
        .or_else(|| v.get("tag"))
        .or_else(|| v.get("version"))
        .and_then(|x| x.as_str())?;
    let (maj, min, pat) = parse_semver(raw_ver)?;
    let clean = format!("{maj}.{min}.{pat}");
    let url = v
        .get("html_url")
        .and_then(|x| x.as_str())
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .unwrap_or(fallback_url)
        .to_string();
    Some((clean, url))
}

fn fetch_json(url: &str) -> Result<String, String> {
    #[cfg(windows)]
    let bin = "curl.exe";
    #[cfg(not(windows))]
    let bin = "curl";

    let mut cmd = std::process::Command::new(bin);
    cmd.args([
        "-fsSL",
        "--connect-timeout",
        "5",
        "--max-time",
        "8",
        "-H",
        "Accept: application/json",
        "-H",
        "User-Agent: CliFleet-UpdateCheck",
        url,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW，不闪黑框
    }
    let out = cmd.output().map_err(|e| format!("无法调用 curl: {e}"))?;
    if !out.status.success() {
        return Err(format!("请求失败 ({})", out.status));
    }
    String::from_utf8(out.stdout).map_err(|e| format!("响应编码错误: {e}"))
}

#[tauri::command]
pub async fn check_update() -> Result<UpdateCheck, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let portable = crate::paths::is_portable();

    // 放到阻塞线程池里跑，避免阻塞 Tauri 异步运行时。
    tauri::async_runtime::spawn_blocking(move || {
        let sources = [
            (DOMESTIC_VERSION_URL, DOMESTIC_DOWNLOAD_URL),
            (GITHUB_LATEST_API, GITHUB_RELEASES_URL),
        ];
        let mut last_err = String::new();
        for (api_url, fallback_page) in sources {
            match fetch_json(api_url) {
                Ok(body) => {
                    if let Some((latest, release_url)) = parse_version_payload(&body, fallback_page) {
                        return Ok(UpdateCheck {
                            has_update: is_newer(&latest, &current),
                            current,
                            latest,
                            release_url,
                            portable,
                        });
                    }
                    last_err = "版本信息格式无法解析".into();
                }
                Err(e) => last_err = e,
            }
        }
        Err(format!("检查更新失败: {last_err}"))
    })
    .await
    .map_err(|e| format!("检查更新任务异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_multidigit() {
        assert!(is_newer("v0.8.0", "0.7.0"));
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(!is_newer("0.8.0", "0.8.0"));
        assert!(!is_newer("0.7.9", "0.8.0"));
        assert!(!is_newer("not-a-version", "0.8.0"));
    }

    #[test]
    fn parses_domestic_version_json() {
        let body = r#"{"version":"v0.8.0","tag":"v0.8.0","repo":"https://github.com/dongsheng123132/clifleet"}"#;
        let parsed = parse_version_payload(body, DOMESTIC_DOWNLOAD_URL);
        assert_eq!(parsed, Some(("0.8.0".into(), DOMESTIC_DOWNLOAD_URL.into())));
    }

    #[test]
    fn parses_github_release_api_payload() {
        let body = r#"{"tag_name":"v0.9.1","html_url":"https://github.com/dongsheng123132/clifleet/releases/tag/v0.9.1"}"#;
        let parsed = parse_version_payload(body, GITHUB_RELEASES_URL);
        assert_eq!(
            parsed,
            Some((
                "0.9.1".into(),
                "https://github.com/dongsheng123132/clifleet/releases/tag/v0.9.1".into()
            ))
        );
    }

    #[test]
    fn rejects_non_http_release_url() {
        let body = r#"{"tag_name":"v0.9.1","html_url":"file:///etc/passwd"}"#;
        let parsed = parse_version_payload(body, GITHUB_RELEASES_URL);
        assert_eq!(parsed, Some(("0.9.1".into(), GITHUB_RELEASES_URL.into())));
    }
}
