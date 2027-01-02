@echo off
setlocal
cd /d "%~dp0"
set NEXT_TELEMETRY_DISABLED=1
set "DB_PATH=%LOCALAPPDATA%\HerCompanion\library\girlfriend.db"
set "UPLOADS_DIR=%LOCALAPPDATA%\HerCompanion\library\uploads"
set HOSTNAME=127.0.0.1
set PORT=3000
set ACCESS_PIN=
choice /c LP /m "L = Local only, P = Pair phone on trusted LAN"
if errorlevel 2 (
  set HOSTNAME=0.0.0.0
  for /f %%A in ('powershell -NoProfile -Command "[guid]::NewGuid().ToString('N').Substring(0,12)"') do set ACCESS_PIN=%%A
  if not defined ACCESS_PIN exit /b 1
  powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike '*Loopback*' } | ForEach-Object { 'http://' + $_.IPAddress + ':3000' }"
  echo PIN
  set ACCESS_PIN
)
echo Open http://127.0.0.1:3000 after Ready. Keep this window open.
".\node.exe" server.js
pause
