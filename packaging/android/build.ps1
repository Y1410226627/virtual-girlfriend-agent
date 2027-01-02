$ErrorActionPreference='Stop'
$base='C:/AndroidToolchain'
$env:JAVA_HOME=(Resolve-Path "$base/jdk21/jdk-*/").Path
$env:PATH="$env:JAVA_HOME/bin;$env:PATH"
$bt="$base/sdk/build-tools/35.0.0"
$jar="$base/sdk/platforms/android-35/android.jar"
$work=Join-Path ([io.path]::GetTempPath()) ('her-apk-'+[guid]::NewGuid())
$keys=Join-Path $env:LOCALAPPDATA 'HerCompanionSigning'
New-Item -ItemType Directory -Force $work,$keys,"$work/classes","$work/dex","$PSScriptRoot/../../out"|Out-Null
$store="$keys/her.p12"
$passFile="$keys/password.txt"
if(!(Test-Path $store)){
  if(Test-Path $passFile){throw 'Restore the original signing store before continuing.'}
  [IO.File]::WriteAllText($passFile,[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N'))
  keytool -genkeypair -alias her -keystore $store -storepass:file $passFile -storetype PKCS12 -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Her Companion'
  if($LASTEXITCODE){throw 'Signing store creation failed'}
}
$dest=Join-Path (Resolve-Path "$PSScriptRoot/../../out").Path 'Her-Android.apk'
Push-Location $work
try {
  New-Item -ItemType Directory -Path res/drawable | Out-Null
  $icon = "$PSScriptRoot/../../public/release-icon-192.png"
  if(!(Test-Path $icon)){$icon = "$PSScriptRoot/../../public/icon-192.png"}
  Copy-Item $icon res/drawable/icon.png
  & "$bt/aapt2.exe" compile --dir res -o resources.zip
  if($LASTEXITCODE){throw "Resource compile failed"}
  & "$bt/aapt2.exe" link resources.zip -I $jar --manifest "$PSScriptRoot/AndroidManifest.xml" -o unsigned.apk
  if($LASTEXITCODE){throw 'Resource linking failed'}
  javac -encoding UTF-8 --release 11 -classpath $jar -d classes "$PSScriptRoot/MainActivity.java" "$PSScriptRoot/ChatActivity.java"
  if($LASTEXITCODE){throw 'Java compilation failed'}
  jar cf app.jar -C classes .
  if($LASTEXITCODE){throw 'Jar failed'}
  java -cp "$bt/lib/d8.jar" com.android.tools.r8.D8 --min-api 26 --lib $jar --output dex app.jar
  if($LASTEXITCODE){throw 'DEX failed'}
  jar uf unsigned.apk -C dex classes.dex
  if($LASTEXITCODE){throw 'APK assembly failed'}
  & "$bt/zipalign.exe" 4 unsigned.apk aligned.apk
  if($LASTEXITCODE){throw 'Zipalign failed'}
  java -jar "$bt/lib/apksigner.jar" sign --ks $store --ks-pass "file:$passFile" --out $dest aligned.apk
  if($LASTEXITCODE){throw 'Signature failed'}
  java -jar "$bt/lib/apksigner.jar" verify --verbose $dest
  if($LASTEXITCODE){throw 'Signature check failed'}
} finally {
  Pop-Location
}
