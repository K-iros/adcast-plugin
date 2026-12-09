param(
  [string]$Task = "tasks/adcast-win-smoke.json",
  [switch]$Dry
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

if (-not (Test-Path (Join-Path $root "environment.windows.json"))) {
  throw "缺少 environment.windows.json；先运行 node scripts/create-windows-env.mjs"
}
$env:AGENT_ENV_FILE = Join-Path $root "environment.windows.json"

$keyFile = Join-Path $env:USERPROFILE ".deepseek_key"
if (-not $env:DEEPSEEK_API_KEY -and -not (Test-Path $keyFile)) {
  throw "缺少 DeepSeek key：设置 DEEPSEEK_API_KEY 或写入 $keyFile"
}

$runDir = if ($env:ADCAST_WIN_RUN_DIR) { $env:ADCAST_WIN_RUN_DIR } else { Join-Path $root ("runs\win-" + (Get-Date -Format "yyyyMMdd-HHmmss")) }
if ($Dry) {
  node runtime/run.mjs $Task --dry --run-dir (Join-Path $root "runs\_win_dry")
} else {
  node runtime/run.mjs $Task --run-dir $runDir
}
exit $LASTEXITCODE
