# Elle · Compagne IA

[简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · **Français** · [Русский](README.ru.md) · [Español](README.es.md) · [العربية](README.ar.md)

## [Téléchargements et versions](https://github.com/Y1410226627/virtual-girlfriend-agent/releases)

- [Windows x64 · Setup](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Setup-x64.exe)　Installez la version Windows x64 et ouvrez le raccourci du bureau. Choisissez **L** pour ce PC ou **P** pour connecter un téléphone. Gardez la fenêtre ouverte et suivez l’adresse indiquée. Node.js est inclus.
- [Android · APK](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Android.apk)　Android 8 ou version ultérieure se connecte au PC en marche. Sur le même réseau de confiance, saisissez l’adresse complète et le code du PC. Le trafic HTTP circule en clair.
- [SHA256SUMS.txt](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/SHA256SUMS.txt)

Changez de langue dans la barre latérale, Plus ou Paramètres. Dans Paramètres → Modèles et API, indiquez l’URL, le modèle et la clé d’un service Chat Completions. Testez puis enregistrez.

Les conversations et souvenirs restent stockés sur le PC. Le fournisseur distant reçoit le contexte pertinent et peut facturer les requêtes. Fermez l’application avant de sauvegarder `%LOCALAPPDATA%\HerCompanion\library`. Certains réglages avancés et règles de conversation restent en chinois.

## Node.js 24

```sh
npm ci
npm run dev
```

[localhost:3000](http://localhost:3000) · [MIT](LICENSE) · [简体中文](README.md)
