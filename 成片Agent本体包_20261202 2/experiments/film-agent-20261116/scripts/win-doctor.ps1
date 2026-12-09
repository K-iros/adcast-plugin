$ErrorActionPreference = "Continue"
$root = Split-Path $PSScriptRoot -Parent
$ok = $true
function Check($name, $good, $detail) {
  $mark = if ($good) { "OK  " } else { "MISS" }
  Write-Host ("[{0}] {1}: {2}" -f $mark, $name, $detail)
  if (-not $good) { $script:ok = $false }
}

$node = Get-Command node -ErrorAction SilentlyContinue
Check "Node" ([bool]$node) ($(if ($node) { (& node --version) } else { "未安装（需要 Node 22+）" }))
$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
Check "ffmpeg" ([bool]$ffmpeg) ($(if ($ffmpeg) { (& ffmpeg -version | Select-Object -First 1) } else { "未安装" }))
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
Check "Chrome" (Test-Path $chrome) $chrome
$envFile = Join-Path $root "environment.windows.json"
Check "environment.windows.json" (Test-Path $envFile) $envFile
$keyFile = Join-Path $env:USERPROFILE ".deepseek_key"
Check "DeepSeek key" ([bool]$env:DEEPSEEK_API_KEY -or (Test-Path $keyFile)) ($(if ($env:DEEPSEEK_API_KEY) { "DEEPSEEK_API_KEY 已设置" } elseif (Test-Path $keyFile) { $keyFile } else { "缺少 DEEPSEEK_API_KEY / ~/.deepseek_key" }))
$adcastRepo = "D:\Work\bilibili\ad-casting-agent"
$adcastPy = Join-Path $adcastRepo ".venv\Scripts\python.exe"
Check "ad-cast repo" (Test-Path (Join-Path $adcastRepo "src\adcast\cli.py")) $adcastRepo
Check "ad-cast Python" (Test-Path $adcastPy) $adcastPy
$studio = "http://127.0.0.1:3050"
$studioOk = $false
try { $studioOk = Test-NetConnection 127.0.0.1 -Port 3050 -InformationLevel Quiet -WarningAction SilentlyContinue -ErrorAction SilentlyContinue } catch {}
Write-Host ("[INFO] 3050: {0}（降级模式不需要；完整成片需要）" -f $(if ($studioOk) { "在跑" } else { "未运行" }))
$hyper = Get-Command npx -ErrorAction SilentlyContinue
Write-Host ("[INFO] HyperFrames/npx: {0}（降级模式不需要；完整流程需要）" -f $(if ($hyper) { "npx 在" } else { "npx 未安装" }))
if (-not $ok) { Write-Host "`n关键项缺失：先补齐上面的 MISS。" -ForegroundColor Yellow; exit 1 }
Write-Host "`nWindows 降级启动关键项齐全。启动：scripts\win-start.cmd" -ForegroundColor Green
exit 0
