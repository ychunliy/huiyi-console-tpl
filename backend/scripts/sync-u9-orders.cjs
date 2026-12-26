const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const backend = path.resolve(__dirname, '..');
const key = path.join(os.homedir(), '.ssh', 'huiyi_erp_ed25519');
const target = 'root@8.166.118.182';
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'IdentitiesOnly=yes', '-i', key];

function run(command, args) {
  const result = spawnSync(command, args, { cwd: backend, encoding: 'utf8', timeout: 900000 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, command + ' failed');
  return result.stdout.trim().split(/\r?\n/).at(-1);
}

function node(script, ...args) {
  return run(process.execPath, [path.join(__dirname, script), ...args]);
}

function main() {
  const argument = process.argv[2];
  if (argument === '--paid-shipped-only') {
    assert.equal(process.argv.length, 3, 'Expected only --paid-shipped-only');
    node('download-u9-snapshot.js', argument);
    return;
  }
  const currencyOnly = argument === '--currency-only';
  const mergePaidShipped = argument === '--sync-paid-shipped';
  const syncApproved = argument === '--sync-approved';
  const missingOrder = argument?.match(/^--allow-missing-order=([A-Za-z0-9_-]+)$/)?.[1];
  assert.ok(process.argv.length <= (currencyOnly ? 4 : 3) && (!argument?.startsWith('--') || missingOrder || currencyOnly || mergePaidShipped || syncApproved),
    'Expected a batch path, --sync-approved, --sync-paid-shipped, --currency-only [batch path] or --allow-missing-order=<order number>');
  const existingBatch = currencyOnly ? process.argv[3] : missingOrder || mergePaidShipped || syncApproved ? undefined : argument;
  const downloaded = existingBatch ? undefined : JSON.parse(node('download-u9-snapshot.js', ...(mergePaidShipped ? [argument] : [])));
  if (mergePaidShipped && downloaded.paidShipped.exported === 0) {
    console.log(JSON.stringify({ status: 'NO_MATCHING_ORDERS', paidShipped: downloaded.paidShipped, output: downloaded.output }));
    return;
  }
  const batch = existingBatch ? path.resolve(existingBatch) : downloaded.output;
  if (!existingBatch) node('prepare-u9-batch.js', batch);
  const manifest = path.join(batch, 'batch.json');
  const metadata = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const downloadReport = path.join(batch, 'report.json');
  const paidShipped = fs.existsSync(downloadReport)
    ? JSON.parse(fs.readFileSync(downloadReport, 'utf8')).paidShipped : undefined;
  assert.match(metadata.sourceName, /^SO\d{8}\.xlsx$/);
  if (syncApproved) {
    assert.equal(metadata.mergePaidShipped, undefined);
    metadata.syncApproved = true;
  }
  if (!argument) metadata.reviewMissingFromSnapshot = true;
  if (missingOrder) {
    metadata.allowedMissingOrder = missingOrder;
  }
  if (!argument || missingOrder || syncApproved) {
    fs.writeFileSync(manifest, JSON.stringify(metadata, null, 2));
  }
  const preflight = currencyOnly ? 'currency-preview' : 'preflight';
  const apply = currencyOnly ? 'currency-backfill' : 'apply';
  node('import-u9-batch.cjs', 'local', preflight, batch);
  const remote = run('ssh', [...options, target, 'mktemp -d /root/u9-daily.XXXXXXXX']);
  assert.match(remote, /^\/root\/u9-daily\.[A-Za-z0-9]{8}$/);
  const source = fs.readFileSync(path.join(backend, 'services', 'b2b-reconciliation.service.js'), 'utf8');
  const portable = source.replace("require('./b2b-excel.service')",
    "require('/www/wwwroot/console-tpl/backend/services/b2b-excel.service.js')");
  assert.notEqual(source, portable);
  const reconciliation = path.join(batch, 'reconciliation.cjs');
  fs.writeFileSync(reconciliation, portable);
  run('scp', [...options, path.join(__dirname, 'import-u9-batch.cjs'), reconciliation,
    path.join(backend, 'services', 'u9-accounting-currency.service.js'),
    path.join(batch, 'batch.json'), path.join(batch, metadata.sourceName), target + ':' + remote + '/']);
  const remoteImport = action => JSON.parse(run('ssh', [...options, target,
    'umask 077 && cd ' + remote + ' && node import-u9-batch.cjs production ' + action]));
  remoteImport(preflight);
  const local = JSON.parse(node('import-u9-batch.cjs', 'local', apply, batch));
  let production;
  try {
    production = remoteImport(apply);
  } catch (error) {
    fs.writeFileSync(path.join(batch, 'sync-result.json'), JSON.stringify({
      status: 'PRODUCTION_FAILED', allowedMissingOrder: metadata.allowedMissingOrder,
      local, productionDirectory: remote, error: error.message,
    }, null, 2));
    throw error;
  }
  const report = { status: currencyOnly ? 'CURRENCY_BACKFILL_DONE' : 'SYNC_VERIFIED', scope: metadata.scope,
    allowedMissingOrder: metadata.allowedMissingOrder, paidShipped, local, production };
  fs.writeFileSync(path.join(batch, 'sync-result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, ...(currencyOnly ? { local, production } : metadata.expected), report: path.join(batch, 'sync-result.json') }));
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
