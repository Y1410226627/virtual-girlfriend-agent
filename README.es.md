# Ella · Compañera de IA

[简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en.md) · [Français](README.fr.md) · [Русский](README.ru.md) · **Español** · [العربية](README.ar.md)

## [Descargas y versiones](https://github.com/Y1410226627/virtual-girlfriend-agent/releases)

- [Windows x64 · Setup](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Setup-x64.exe)　Instala la versión para Windows x64 y abre el acceso directo del escritorio. Elige **L** para este equipo o **P** para conectar el móvil. Mantén la ventana abierta y visita la dirección indicada. Incluye Node.js.
- [Android · APK](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/Her-Android.apk)　Android 8 o posterior se conecta al PC encendido. Usa la misma red de confianza e introduce la URL completa y el PIN del PC. HTTP transmite datos sin cifrar.
- [SHA256SUMS.txt](https://github.com/Y1410226627/virtual-girlfriend-agent/releases/latest/download/SHA256SUMS.txt)

Cambia el idioma en la barra lateral, Más o Ajustes. En Ajustes → Modelos y API, introduce la URL base, el ID del modelo y la clave de un servicio Chat Completions. Prueba y guarda.

Los chats y recuerdos se guardan en el PC. El proveedor remoto recibe el contexto pertinente y puede cobrar por las consultas. Cierra la aplicación antes de copiar `%LOCALAPPDATA%\HerCompanion\library`. Algunos ajustes avanzados y reglas de conversación siguen en chino.

## Node.js 24

```sh
npm ci
npm run dev
```

[localhost:3000](http://localhost:3000) · [MIT](LICENSE) · [简体中文](README.md)
