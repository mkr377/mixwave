$ErrorActionPreference = 'Stop'

$root = 'd:\Projects\mixwave'
$outDir = Join-Path $root 'dist\MixWave-Windows'
$nativeDir = Join-Path $root 'desktop\native'
$icoPath = Join-Path $nativeDir 'MixWave.ico'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $csc)) {
  throw "csc.exe not found at $csc"
}

# 1. Generate multi-size high-res MixWave.ico from assets\icon.png
python -c "from PIL import Image; img = Image.open(r'$root\assets\icon.png').convert('RGBA'); img.save(r'$icoPath', format='ICO', sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])"
if ($LASTEXITCODE -ne 0) { throw 'Failed to generate MixWave.ico' }

# 2. Locate WebView2 DLLs
$wv2Candidates = @(
  'C:\Program Files\HP\Overlay',
  'C:\Program Files\HP\OmenInstallMonitor'
)
$wv2Dir = $wv2Candidates | Where-Object { Test-Path (Join-Path $_ 'Microsoft.Web.WebView2.WinForms.dll') } | Select-Object -First 1
if (-not $wv2Dir) {
  throw 'WebView2 DLLs not found on system'
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# 3. Copy WebView2 runtime DLLs, server.mjs, and dist-web into portable MixWave-Windows folder
Copy-Item (Join-Path $wv2Dir 'Microsoft.Web.WebView2.Core.dll') $outDir -Force
Copy-Item (Join-Path $wv2Dir 'Microsoft.Web.WebView2.WinForms.dll') $outDir -Force
Copy-Item (Join-Path $wv2Dir 'WebView2Loader.dll') $outDir -Force
$nativeSub = Join-Path $outDir 'runtimes\win-x64\native'
New-Item -ItemType Directory -Force -Path $nativeSub | Out-Null
Copy-Item (Join-Path $wv2Dir 'WebView2Loader.dll') $nativeSub -Force
Copy-Item (Join-Path $root 'desktop\server.mjs') (Join-Path $outDir 'server.mjs') -Force

$dstWeb = Join-Path $outDir 'dist-web'
if (Test-Path $dstWeb) { Remove-Item $dstWeb -Recurse -Force }
Copy-Item (Join-Path $root 'dist-web') $dstWeb -Recurse -Force

# 4. Compile native x64 MixWave.exe with embedded MixWave.ico
$exeOut = Join-Path $outDir 'MixWave.exe'
$coreDll = Join-Path $outDir 'Microsoft.Web.WebView2.Core.dll'
$winformsDll = Join-Path $outDir 'Microsoft.Web.WebView2.WinForms.dll'
$csFile = Join-Path $nativeDir 'MixWaveApp.cs'

& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  "/out:$exeOut" `
  "/win32icon:$icoPath" `
  /r:System.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  "/r:$coreDll" `
  "/r:$winformsDll" `
  "$csFile"

if ($LASTEXITCODE -ne 0) { throw 'csc.exe compilation failed' }

$exeSize = [Math]::Round((Get-Item $exeOut).Length / 1KB, 1)
$totalMb = [Math]::Round(((Get-ChildItem $outDir -Recurse -File | Measure-Object -Property Length -Sum).Sum) / 1MB, 2)
Write-Output "BUILD_EXE_OK=$exeOut (${exeSize} KB exe, ${totalMb} MB total folder)"
