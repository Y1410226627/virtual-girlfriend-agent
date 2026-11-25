$ErrorActionPreference = 'Continue'
Set-Location $PSScriptRoot
$env:NEXT_TELEMETRY_DISABLED = '1'
$log = Join-Path $env:TEMP 'gf-server.log'
"[$(Get-Date -Format o)] starting next server" | Out-File -FilePath $log -Append -Encoding utf8
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'D:\node\node.exe' }
& $node "$PSScriptRoot\node_modules\next\dist\bin\next" start -p 3000 -H 127.0.0.1 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
