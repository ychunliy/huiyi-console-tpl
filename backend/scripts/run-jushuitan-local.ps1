param([Parameter(Mandatory=$true)][string]$Node)

$ErrorActionPreference = 'Stop'
$backend = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $backend 'logs'
[void][IO.Directory]::CreateDirectory($dir)
$log = Join-Path $dir ('jushuitan-' + [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd') + '.log')
# Both machines use the same credentials; give the cloud job the first API slot.
Start-Sleep -Seconds 160
$worker = Join-Path $PSScriptRoot 'sync-jushuitan-orders.cjs'
$err = $log + '.stderr'
$p = Start-Process -FilePath $Node -ArgumentList "`"$worker`" local apply" -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $log -RedirectStandardError $err
if ((Get-Item -LiteralPath $err).Length -gt 0) {
  Get-Content -LiteralPath $err -Encoding UTF8 | Add-Content -LiteralPath $log -Encoding UTF8
}
exit $p.ExitCode
