# 她 · 虛擬女友 Agent

[简体中文](README.md) · **繁體中文** · [English](README.en.md) · [Français](README.fr.md) · [Русский](README.ru.md) · [Español](README.es.md) · [العربية](README.ar.md)

## [下載與版本記錄](https://github.com/Y1410226627/virtual-girlfriend-agent/releases)

- [Windows x64 · Setup](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Setup-x64.exe)　Windows 安裝程式內含 Node.js。開啟桌面捷徑，按 **L** 在本機使用，按 **P** 允許手機連線。保持視窗開啟，依提示打開瀏覽器。
- [Android · APK](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Android.apk)　Android 8 以上。手機和電腦連上同一個可信網路，輸入電腦顯示的完整網址和密碼。對話與儲存由電腦處理。HTTP 為明文傳輸。
- [SHA256SUMS.txt](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/SHA256SUMS.txt)

從側欄、手機「更多」或設定頁切換語言。在「設定 → 模型與介面」填入支援 Chat Completions 的服務網址、模型 ID 和金鑰，再測試並儲存。

對話與長期記憶存於電腦。遠端模型會收到相關內容並可能收費。關閉應用程式後備份 `%LOCALAPPDATA%\HerCompanion\library`。進階說明及部分互動規則仍使用簡體中文。

## Node.js 24

```sh
npm ci
npm run dev
```

[localhost:3000](http://localhost:3000) · [MIT](LICENSE) · [简体中文](README.md)
