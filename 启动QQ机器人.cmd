@echo off
chcp 65001 >nul
cd /d "%~dp0integrations\qqbot"
if not exist ".venv\Scripts\python.exe" (
  echo [QQ] creating virtual environment...
  python -m venv .venv
  ".venv\Scripts\python.exe" -m pip install -U pip
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)
echo [QQ] starting QQ bot bridge...
".venv\Scripts\python.exe" main.py
echo.
echo [QQ] stopped. Press any key to close.
pause >nul
