param([Parameter(Mandatory=$true)][string]$Node)

$ErrorActionPreference = 'Stop'
$backend = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $backend 'logs'
[void][IO.Directory]::CreateDirectory($dir)
$log = Join-Path $dir ('jushuitan-' + [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd') + '.log')
$OutputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Continue'
& $Node (Join-Path $PSScriptRoot 'sync-jushuitan-orders.cjs') local apply *>> $log
exit $LASTEXITCODE
