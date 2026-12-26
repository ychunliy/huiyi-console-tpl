param([Parameter(Mandatory=$true)][string]$Node, [switch]$UpdateTokenOnly, [switch]$SkipPreflight)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$ssh = 'C:/Windows/System32/OpenSSH/ssh.exe'
$dest = 'root@8.166.118.182'
$identity = Join-Path $env:USERPROFILE '.ssh/huiyi_erp_ed25519'
$options = @('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes',
  '-o','ConnectTimeout=10','-i',$identity,$dest)

function Send-PrivateFile {
  param([string]$File, [string]$Command)
  $payload = [Convert]::ToBase64String([IO.File]::ReadAllBytes($File))
  try {
    # Pass data over SSH stdin, never in command arguments or terminal output.
    $prefix = 'set -eu; umask 077; tmp=$(mktemp); trap ''rm -f "$tmp"'' EXIT; tr -d ''\r\n'' | base64 -d > "$tmp"; test -s "$tmp"; '
    $payload | & $ssh @options ($prefix + $Command)
    if ($LASTEXITCODE -ne 0) { throw 'File staging failed.' }
  } finally { $payload = $null }
}

$config = Join-Path $root 'backend/.env.jushuitan.local'
$tokenPath = Join-Path $env:LOCALAPPDATA 'HuiyiERP/jushuitan-token.local'
$token = Get-Content -LiteralPath $tokenPath -Raw | ConvertFrom-Json
if (-not $token.access_token -or [DateTimeOffset]::Parse($token.expires_at_utc) -le [DateTimeOffset]::UtcNow) {
  throw 'Local token is missing or expired.'
}

if (-not $UpdateTokenOnly) {
  & $ssh @options 'set -eu; install -d -m 0755 /opt/huiyi-jushuitan/{scripts,services}; install -d -m 0710 -o root -g www /etc/huiyi-jushuitan'
  if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the service directories.' }
  foreach ($f in @('scripts/sync-jushuitan-orders.cjs','services/jushuitan-client.service.cjs','services/jushuitan-local-orders.service.cjs')) {
    Send-PrivateFile (Join-Path $root "backend/$f") ('install -m 0644 "$tmp" /opt/huiyi-jushuitan/' + $f)
  }
  foreach ($f in @('huiyi-jushuitan.service','huiyi-jushuitan.timer')) {
    Send-PrivateFile (Join-Path $PSScriptRoot $f) ('install -m 0644 "$tmp" /etc/systemd/system/' + $f)
  }
}

$sendConfig = @'
const fs = require('node:fs');
const env = require('node:util').parseEnv(fs.readFileSync(process.argv[1], 'utf8'));
const safe = ['JUSHUITAN_APP_KEY', 'JUSHUITAN_APP_SECRET'].map(key => {
  const value = env[key]?.trim();
  if (!value || /[\s\x22\x27#*]/.test(value)) process.exit(1);
  return key + '=' + value;
});
process.stdout.write(Buffer.from(safe.join('\n') + '\n').toString('base64'));
'@
$privateConfig = & $Node -e $sendConfig $config
if ($LASTEXITCODE -ne 0 -or -not $privateConfig) { throw 'App credentials are incomplete.' }
$payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@{
  access_token = $token.access_token
  expires_at_utc = $token.expires_at_utc
} | ConvertTo-Json -Compress)))
try {
  foreach ($entry in @(@{name='jushuitan.env';data=$privateConfig}, @{name='jushuitan-token.local';data=$payload})) {
    $name = $entry.name
    $command = 'set -eu; umask 077; cd /etc/huiyi-jushuitan; tmp=$(mktemp); trap ''rm -f "$tmp"'' EXIT; tr -d ''\r\n'' | base64 -d > "$tmp"; test -s "$tmp"; install -m 0600 -o www -g www "$tmp" .' + $name + '.new; mv -f .' + $name + '.new ' + $name
    $entry.data | & $ssh @options $command
    if ($LASTEXITCODE -ne 0) { throw 'Private credential installation failed.' }
  }
} finally { $privateConfig = $null; $payload = $null; $token = $null }
if (-not $UpdateTokenOnly -and -not $SkipPreflight) {
  & $ssh @options 'set -eu; systemctl daemon-reload; cd /www/wwwroot/console-tpl/backend; runuser -u www -- /www/server/nodejs/v24.23.0/bin/node /opt/huiyi-jushuitan/scripts/sync-jushuitan-orders.cjs production check'
  if ($LASTEXITCODE -ne 0) { throw 'Production preflight did not pass; no orders were modified.' }
}
