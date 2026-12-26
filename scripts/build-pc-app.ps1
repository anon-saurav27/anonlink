$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktopDir = Join-Path $root 'desktop'
$distDir = Join-Path $root 'dist'
$sdkDir = Join-Path $desktopDir 'webview2-sdk'
$icoPath = Join-Path $desktopDir 'anonlink.ico'
$csPath = Join-Path $desktopDir 'AnonLink.cs'
$outExe = Join-Path $distDir 'AnonLink.exe'

New-Item -ItemType Directory -Force -Path $desktopDir | Out-Null
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression.FileSystem

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Render-IconPngBytes([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $scale = $size / 128.0
  $bgPath = New-RoundedRectPath (0) (0) ($size - 0.5) ($size - 0.5) ($size * 0.22)
  $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 30, 94, 255))
  $g.FillPath($bgBrush, $bgPath)

  $g.TranslateTransform($size * 0.5, $size * 0.5)
  $g.RotateTransform(-45)

  $penW = [math]::Max(1.6, 10.5 * $scale)
  $whitePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, $penW)
  $softPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 200, 220, 255), $penW)

  $pillW = 46 * $scale
  $pillH = 26 * $scale
  $pillR = $pillH * 0.5

  $leftLink = New-RoundedRectPath (-$pillW * 0.72) (-$pillH * 0.5) $pillW $pillH $pillR
  $rightLink = New-RoundedRectPath (-$pillW * 0.28) (-$pillH * 0.5) $pillW $pillH $pillR

  $g.DrawPath($softPen, $rightLink)
  $g.DrawPath($whitePen, $leftLink)
  $g.ResetTransform()

  $dotR = 11 * $scale
  $dotX = 96 * $scale - $dotR
  $dotY = 32 * $scale - $dotR
  $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 40, 196, 128))
  $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 30, 94, 255), [math]::Max(1.2, 4.0 * $scale))
  $g.FillEllipse($dotBrush, $dotX, $dotY, $dotR * 2, $dotR * 2)
  $g.DrawEllipse($borderPen, $dotX, $dotY, $dotR * 2, $dotR * 2)

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()

  $ms.Dispose(); $borderPen.Dispose(); $dotBrush.Dispose()
  $leftLink.Dispose(); $rightLink.Dispose(); $softPen.Dispose(); $whitePen.Dispose()
  $bgPath.Dispose(); $bgBrush.Dispose(); $g.Dispose(); $bmp.Dispose()
  return ,$bytes
}

# 1. Generate multi-size Windows .ico + web icons
$sizes = @(16, 32, 48, 64, 256)
$frames = @()
foreach ($sz in $sizes) { $frames += ,(Render-IconPngBytes $sz) }

$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)
$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $sz = $sizes[$i]; $data = $frames[$i]
  $wByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
  $bw.Write($wByte); $bw.Write($wByte); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$data.Length); $bw.Write([uint32]$offset)
  $offset += $data.Length
}
for ($i = 0; $i -lt $frames.Count; $i++) { $bw.Write($frames[$i]) }
$bw.Close(); $fs.Close()
Write-Output "[build-pc] Generated icon: $icoPath"

$webappDir = Join-Path $root 'webapp'
if (Test-Path $webappDir) {
  Copy-Item -Force $icoPath (Join-Path $webappDir 'favicon.ico')
  [System.IO.File]::WriteAllBytes((Join-Path $webappDir 'icon-192.png'), (Render-IconPngBytes 192))
  [System.IO.File]::WriteAllBytes((Join-Path $webappDir 'icon-512.png'), (Render-IconPngBytes 512))
  Write-Output "[build-pc] Exported webapp/favicon.ico, icon-192.png, icon-512.png"
}

# 2. Ensure official Microsoft.Web.WebView2 SDK DLLs are available
$coreDll = Join-Path $distDir 'Microsoft.Web.WebView2.Core.dll'
$winformsDll = Join-Path $distDir 'Microsoft.Web.WebView2.WinForms.dll'
$loaderDll = Join-Path $distDir 'WebView2Loader.dll'

if (-not ((Test-Path $coreDll) -and (Test-Path $winformsDll) -and (Test-Path $loaderDll))) {
  New-Item -ItemType Directory -Force -Path $sdkDir | Out-Null
  $nupkg = Join-Path $sdkDir 'Microsoft.Web.WebView2.nupkg'
  $extractDir = Join-Path $sdkDir 'pkg'
  if (-not (Test-Path $extractDir)) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $url = 'https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40'
    Write-Output "[build-pc] Downloading Microsoft.Web.WebView2 NuGet package..."
    Invoke-WebRequest -Uri $url -OutFile $nupkg -UseBasicParsing
    [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkg, $extractDir)
  }

  $foundCore = Get-ChildItem -Path (Join-Path $extractDir 'lib') -Recurse -Filter 'Microsoft.Web.WebView2.Core.dll' |
    Where-Object { $_.FullName -match 'net462|net45' } | Select-Object -First 1
  $foundWinForms = Get-ChildItem -Path (Join-Path $extractDir 'lib') -Recurse -Filter 'Microsoft.Web.WebView2.WinForms.dll' |
    Where-Object { $_.FullName -match 'net462|net45' } | Select-Object -First 1
  $foundLoader = Get-ChildItem -Path (Join-Path $extractDir 'runtimes\win-x64\native') -Filter 'WebView2Loader.dll' | Select-Object -First 1

  if (-not $foundCore -or -not $foundWinForms -or -not $foundLoader) {
    throw "Could not locate required WebView2 DLLs inside $extractDir"
  }

  Copy-Item -Force $foundCore.FullName $coreDll
  Copy-Item -Force $foundWinForms.FullName $winformsDll
  Copy-Item -Force $foundLoader.FullName $loaderDll
  Write-Output "[build-pc] Copied WebView2 DLLs into $distDir"
}

# 3. Compile native x64 WinForms + embedded WebView2 Desktop App
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }

& $csc /nologo /target:winexe /platform:x64 /optimize+ `
  "/win32icon:$icoPath" `
  "/out:$outExe" `
  /reference:System.Windows.Forms.dll `
  /reference:System.Drawing.dll `
  /reference:System.Web.Extensions.dll `
  /reference:System.Threading.Tasks.dll `
  /reference:Microsoft.CSharp.dll `
  "/reference:$coreDll" `
  "/reference:$winformsDll" `
  $csPath

if ($LASTEXITCODE -ne 0) {
  throw "csc.exe compilation failed with exit code $LASTEXITCODE"
}

$info = Get-Item $outExe
Write-Output "[build-pc] Built native WebView2 desktop app: $($info.FullName) ($([math]::Round($info.Length / 1KB, 1)) KB)"
