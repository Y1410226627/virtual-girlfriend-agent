# Her · AI companion

[简体中文](README.md) · [繁體中文](README.zh-TW.md) · **English** · [Français](README.fr.md) · [Русский](README.ru.md) · [Español](README.es.md) · [العربية](README.ar.md)

## [Downloads and releases](https://github.com/Y1410226627/virtual-girlfriend-agent/releases)

- [Windows x64 · Setup](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Setup-x64.exe)　Run the Windows x64 installer and open the desktop shortcut. Choose **L** for this PC or **P** to connect a phone. Keep the window open and visit the address it shows. Node.js is included.
- [Android · APK](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Android.apk)　Android 8+ connects to the running PC. On the same trusted network, enter the full server URL and PIN shown on the PC. HTTP traffic is unencrypted.
- [SHA256SUMS.txt](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/SHA256SUMS.txt)

Change language in the sidebar, More or Settings. In Settings → Models & API, enter the base URL, model ID and key of a Chat Completions provider. Test, save and activate.

Chats and long-term memories live on your PC. Remote providers receive relevant context and may charge for requests. Close the app before backing up `%LOCALAPPDATA%\HerCompanion\library`. Some advanced controls and conversational rules are still in Chinese.

## Node.js 24

```sh
npm ci
npm run dev
```

[localhost:3000](http://localhost:3000) · [MIT](LICENSE) · [简体中文](README.md)
