$ErrorActionPreference = 'Stop'
$nodeExe = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
if (!(Test-Path -LiteralPath $nodeExe)) { throw 'Node runtime missing' }
$folder = Join-Path $env:LOCALAPPDATA 'HuiyiTmall'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$launcher = Join-Path $folder 'host.cmd'
$manifest = Join-Path $folder 'cn.geeksdom.tmall.json'
$hostScript = Join-Path $PSScriptRoot 'host.cjs'
@("@echo off", "@`"$nodeExe`" `"$hostScript`" %1") | Set-Content -LiteralPath $launcher -Encoding ASCII
$config = @{
  name = 'cn.geeksdom.tmall'
  description = 'Huiyi Tmall order sync'
  path = $launcher
  type = 'stdio'
  allowed_origins = @('chrome-extension://hmniieehhbpanidhplabdflgbonbpeel/')
}
[IO.File]::WriteAllText($manifest, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$reg = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\cn.geeksdom.tmall'
New-Item -Path $reg -Force | Out-Null
Set-Item -Path $reg -Value $manifest
Get-Item -Path $reg | Select-Object -ExpandProperty Name
