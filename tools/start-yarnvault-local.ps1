$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $env:LOCALAPPDATA 'YarnVault'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$serverScript = Join-Path $PSScriptRoot 'yarnvault-local.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$port = if ($env:YARNVAULT_LOCAL_PORT) { [int]$env:YARNVAULT_LOCAL_PORT } else { 4444 }
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
  Write-Output "Port $port is already in use; no new process started."
  exit 0
}
$outLog = Join-Path $dataDir 'server.log'
$errLog = Join-Path $dataDir 'server-error.log'
$process = Start-Process -FilePath $node -ArgumentList @('"' + $serverScript + '"') -WorkingDirectory $projectDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
for ($i = 0; $i -lt 50; $i++) {
  if ($process.HasExited) { throw "YarnVault failed to start. See $errLog" }
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Where-Object OwningProcess -eq $process.Id) {
    Write-Output "YarnVault started on port $port (PID $($process.Id))."
    exit 0
  }
  Start-Sleep -Milliseconds 200
  $process.Refresh()
}
throw "YarnVault did not start in time. See $errLog"
