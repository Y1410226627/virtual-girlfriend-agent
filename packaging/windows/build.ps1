$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
$work=Join-Path ([IO.Path]::GetTempPath()) ("her-build-"+[guid]::NewGuid())
$stage=Join-Path $work 'payload'
$env:DB_PATH=Join-Path $work 'blank.db'
$env:UPLOADS_DIR=Join-Path $work 'uploads'
$env:NEXT_TELEMETRY_DISABLED='1'
$env:DESKTOP_PACKAGE='1'
$env:NODE_ENV='production'
Push-Location $root
try {
  if ((Test-Path .env.local) -or (Test-Path .env) -or (Test-Path data)) { throw 'Build from a clean public checkout.' }
  node node_modules/next/dist/bin/next build
  if ($LASTEXITCODE) {throw 'Next build failed'}
  New-Item -ItemType Directory -Path $stage | Out-Null
  Copy-Item .next/standalone/* $stage -Recurse -Force
  if(!(Test-Path "$stage/server.js")) {throw 'Missing standalone server'}
  Copy-Item .next/static "$stage/.next/static" -Recurse
  Copy-Item public "$stage/public" -Recurse
  Copy-Item (Get-Command node.exe).Source "$stage/node.exe"
  Copy-Item packaging/windows/Her.cmd,LICENSE $stage
  $unsafe=Get-ChildItem $stage -Recurse -Force -File | Where-Object { $_.Name -match '^\.env($|\.)|\.(db|sqlite|jks|p12|pem|key)(-|$)' }
  if ($unsafe) {throw 'Unexpected runtime files'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,"$work/app.zip")
  New-Item -ItemType Directory -Force out | Out-Null
  $compiler="$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
  $setup=Join-Path $root "out\Her-Setup-x64.exe"
  $source=Join-Path $PSScriptRoot "Setup.cs"
  & $compiler /nologo /target:winexe /platform:x64 /r:Microsoft.CSharp.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/resource:$work/app.zip,payload" "/out:$setup" "$source"
  if($LASTEXITCODE){throw 'Setup compilation failed'}
} finally {
  Pop-Location
}
