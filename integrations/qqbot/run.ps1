$ErrorActionPreference = 'Continue'
Set-Location $PSScriptRoot
$env:PYTHONIOENCODING = 'utf-8'
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new() } catch { }
$log = Join-Path $env:TEMP 'gf-qqbot.log'
"[$(Get-Date -Format o)] starting qqbot" | Out-File -FilePath $log -Append -Encoding utf8
& "$PSScriptRoot\.venv\Scripts\python.exe" -u "$PSScriptRoot\main.py" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
