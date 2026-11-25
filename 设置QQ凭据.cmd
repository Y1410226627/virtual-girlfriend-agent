@echo off
chcp 65001 >nul
cd /d "%~dp0integrations\qqbot"
if not exist ".venv\Scripts\python.exe" (
  echo [QQ] installing python dependencies...
  python -m venv .venv
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)
echo [QQ] opening credential setup...
".venv\Scripts\python.exe" setup_credentials.py
echo.
echo Done. Press any key to close.
pause >nul
