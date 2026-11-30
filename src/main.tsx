import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { I18nProvider } from "./i18n";
import { installBugTrap } from "./clifleet/bugtrap";
import { initPrefs } from "./clifleet/prefs";
import "./globals.css";

// 本地 bug 收集：未捕获错误 / Promise 拒绝 / console.error → ~/.clifleet/logs/clifleet.jsonl
installBugTrap();

// 先加载 Rust 侧 prefs.json（500ms 超时兜底），确保语言、字号、侧栏状态首帧即准、零闪烁。
void initPrefs().finally(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <I18nProvider>
        <App />
      </I18nProvider>
    </React.StrictMode>,
  );
});
