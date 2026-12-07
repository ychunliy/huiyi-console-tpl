// Run from /www/wwwroot/console-tpl after extracting the update into a separate folder.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = '/www/wwwroot/console-tpl';
const payload = path.resolve(__dirname, '..');
const backend = path.join(root, 'backend');
const pm2Name = 'console-backend';
let backup, changed = false;
const records = [];
function pm2(...args) { return execFileSync('pm2', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }); }
function run(node, helper, mode, env, ...args) {
  const result = spawnSync(node, [helper, mode, ...args], { cwd: backend, env, stdio: 'inherit', timeout: 180000 });
  if (result.error || result.status !== 0) throw new Error(mode + ' failed');
}
async function main() {
  assert.equal(process.platform, 'linux', 'Run this script in the server terminal');
  assert.equal(fs.realpathSync(process.cwd()), root, 'Run from the production ERP project directory');
  const manifest = JSON.parse(fs.readFileSync(path.join(payload, 'release-manifest.json'), 'utf8'));
  assert.equal(manifest.release, 'erp-access-20261207');
  for (const file of manifest.files) {
    assert.ok(!path.isAbsolute(file.path) && !file.path.split('/').includes('..'));
    const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(payload, file.path))).digest('hex');
    assert.equal(digest, file.sha256, 'Package file checksum mismatch: ' + file.path);
  }
  const processes = JSON.parse(pm2('jlist')).filter(p => p.name === pm2Name);
  assert.ok(processes.length && processes.every(p => p.pm2_env.status === 'online'), 'Production PM2 process is not online');
  for (const p of processes) {
    assert.equal(fs.realpathSync(p.pm2_env.pm_cwd), backend, 'Unexpected PM2 working directory');
    assert.equal(fs.realpathSync(p.pm2_env.pm_exec_path), path.join(backend, 'app.js'), 'Unexpected PM2 entry file');
    assert.equal(p.pm2_env.APP_ENV || p.pm2_env.env?.APP_ENV, 'production', 'Existing PM2 process must use production settings');
  }
  assert.ok(fs.existsSync(path.join(backend, '.env.production')), 'Missing server production configuration');
  assert.ok(process.env.MATERIAL_INITIAL_PASSWORD?.length >= 6, 'Supply MATERIAL_INITIAL_PASSWORD for the new account');
  const env = { ...process.env, ...processes[0].pm2_env.env };
  for (const [key, value] of Object.entries(processes[0].pm2_env)) {
    if (/^[A-Z][A-Z0-9_]*$/.test(key) && ['string', 'number'].includes(typeof value)) env[key] = String(value);
  }
  env.APP_ENV = 'production';
  const interpreter = processes[0].pm2_env.exec_interpreter;
  const node = interpreter && path.isAbsolute(interpreter) ? interpreter : process.execPath;
  const helper = path.join(payload, 'backend/scripts/check-access-release.cjs');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  backup = path.join(root, 'deploy-backups', 'access-' + stamp);
  fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
  run(node, helper, 'preflight', env, path.join(backup, 'access-before.json'));
  const changes = [...manifest.backendFiles, 'frontend/dist'];
  for (const relative of changes) {
    const target = path.join(root, relative);
    assert.ok(!fs.existsSync(target) || !fs.lstatSync(target).isSymbolicLink(), 'Release target must not be a symlink: ' + relative);
    const present = fs.existsSync(target);
    records.push({ path: relative, present });
    if (present) {
      const dest = path.join(backup, relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(target, dest, { recursive: true });
    }
  }
  fs.writeFileSync(path.join(backup, 'files.json'), JSON.stringify(records, null, 2), { mode: 0o600 });
  changed = true;
  for (const relative of manifest.backendFiles) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(payload, relative), target);
  }
  env.MATERIAL_INITIAL_PASSWORD = process.env.MATERIAL_INITIAL_PASSWORD;
  run(node, helper, 'initialize', env);
  console.log(pm2('restart', pm2Name));
  let healthy = false;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:' + (env.PORT || '3000') + '/api/health', { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await response.json()).status === 'ok') { healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(healthy, 'ERP did not restart successfully');
  run(node, helper, 'smoke', env);
  // New hashed assets are copied first; index.html switches clients after API verification.
  const built = path.join(payload, 'frontend/dist');
  const live = path.join(root, 'frontend/dist');
  fs.mkdirSync(live, { recursive: true });
  for (const name of fs.readdirSync(built).filter(name => name !== 'index.html')) {
    fs.cpSync(path.join(built, name), path.join(live, name), { recursive: true });
  }
  fs.copyFileSync(path.join(built, 'index.html'), path.join(live, 'index.html.access-new'));
  fs.renameSync(path.join(live, 'index.html.access-new'), path.join(live, 'index.html'));
  const result = { release: manifest.release, completedAt: new Date().toISOString(), backup, checks: 'passed' };
  fs.writeFileSync(path.join(root, 'deploy-backups', 'access-latest.json'), JSON.stringify(result, null, 2));
  console.log('RELEASE_OK: permissions management is deployed. Backup: ' + backup);
}
main().catch(error => {
  console.error('RELEASE_FAILED: ' + error.message);
  if (changed) {
    try {
      for (const record of records) {
        const target = path.join(root, record.path);
        if (record.present) fs.cpSync(path.join(backup, record.path), target, { recursive: true });
        else fs.rmSync(target, { force: true });
      }
      console.log(pm2('restart', pm2Name));
      console.error('Previous code restored. Added access tables/accounts were preserved. Backup: ' + backup);
    } catch (restoreError) { console.error('Automatic code restore needs attention: ' + restoreError.message + '. Backup: ' + backup); }
  }
  process.exitCode = 1;
});
