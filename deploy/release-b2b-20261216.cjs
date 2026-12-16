// Upload beside release-manifest.json, then run from the existing ERP root.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = '/www/wwwroot/console-tpl';
const NAME = 'console-backend';
const BACKEND_FILES = [
  'backend/controllers/b2b-orders.controller.js',
  'backend/controllers/order-import.controller.js',
  'backend/routes/b2b-orders.routes.js',
  'backend/services/order-import.service.js',
  'backend/services/b2b-excel.service.js',
  'backend/scripts/migrate-b2b-excel.js',
  'backend/db/migrations/2026-11-10_create_b2b_orders.sql',
];
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function safe(root, relative) {
  assert.ok(relative && !path.isAbsolute(relative) && !relative.includes('\\'));
  assert.ok(relative.split('/').every(p => p && p !== '.' && p !== '..'), 'Invalid path');
  let target = root;
  for (const part of relative.split('/')) {
    target = path.join(target, part);
    assert.ok(!fs.existsSync(target) || !fs.lstatSync(target).isSymbolicLink(), 'Symlink: ' + relative);
  }
  return target;
}
function verifyPackage(payload) {
  const manifest = JSON.parse(fs.readFileSync(path.join(payload, 'release-manifest.json'), 'utf8'));
  assert.equal(manifest.release, 'b2b-excel-20261216');
  assert.deepEqual(manifest.backendFiles, BACKEND_FILES);
  assert.equal(manifest.frontendTarget, 'frontend/dist');
  assert.equal(manifest.u9AutomaticSyncIncluded, false);
  assert.equal(manifest.databaseRowsIncluded, false);
  const seen = new Set();
  for (const file of manifest.files) {
    assert.ok(!seen.has(file.path), 'Duplicate package entry');
    seen.add(file.path);
    assert.ok(BACKEND_FILES.includes(file.path) || file.path.startsWith('frontend/dist/') || file.path === 'deploy/b2b-update-20261216.md', 'Unexpected file');
    assert.equal(digest(fs.readFileSync(safe(payload, file.path))), file.sha256, 'Package checksum: ' + file.path);
  }
  for (const file of [...BACKEND_FILES, 'frontend/dist/index.html']) assert.ok(seen.has(file), 'Missing package file: ' + file);
  return manifest;
}
function atomicCopy(input, output) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const previous = fs.statSync(fs.existsSync(output) ? output : path.dirname(output));
  const temporary = output + '.b2b-' + crypto.randomUUID();
  try {
    fs.copyFileSync(input, temporary);
    fs.chmodSync(temporary, fs.existsSync(output) ? previous.mode & 0o777 : 0o644);
    if (process.platform !== 'win32') fs.chownSync(temporary, previous.uid, previous.gid);
    fs.renameSync(temporary, output);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
function restoreCode(root, backup, records) {
  for (const record of records) {
    const target = safe(root, record.path);
    if (record.present) {
      if (record.path === 'frontend/dist') {
        // Keep old and new hashed assets available, restoring the old entry last.
        fs.cpSync(path.join(backup, record.path), target, { recursive: true, filter: source => path.basename(source) !== 'index.html' });
        atomicCopy(path.join(backup, record.path, 'index.html'), path.join(target, 'index.html'));
      } else atomicCopy(path.join(backup, record.path), target);
    } else if (fs.existsSync(target)) fs.unlinkSync(target);
  }
}
function pm2(...args) {
  return execFileSync('pm2', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

async function worker(mode, root, backup) {
  const backend = path.join(root, 'backend');
  require(path.join(backend, 'config/load-env.js'));
  assert.equal(process.env.APP_ENV, 'production');
  assert.equal(process.env.DB_NAME, 'console-backend', 'Unexpected production database');
  for (const dependency of ['xlsx', 'exceljs', 'mysql2/promise', 'jsonwebtoken', 'express']) require.resolve(dependency, { paths: [backend] });
  const mysql = require(require.resolve('mysql2/promise', { paths: [backend] }));
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    charset: 'utf8mb4', dateStrings: true,
  });
  try {
    const [[actual]] = await connection.query('SELECT DATABASE() AS name');
    assert.equal(actual.name, 'console-backend');
    const tables = ['b2b_orders', 'b2b_order_items', 'b2b_import_files'];
    if (mode === 'preflight') {
      const baseline = {};
      await connection.beginTransaction();
      for (const table of tables) {
        const [found] = await connection.query('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table]);
        if (!found.length) { baseline[table] = null; continue; }
        const [columns] = await connection.query(`SHOW COLUMNS FROM ${table}`);
        const [rows] = await connection.query(`SELECT * FROM ${table}`);
        fs.writeFileSync(path.join(backup, table + '.json'), JSON.stringify(rows), { mode: 0o600 });
        baseline[table] = { count: rows.length, columns: columns.map(column => ({ name: column.Field, numeric: /^(decimal|numeric|float|double|int|bigint|smallint|tinyint|mediumint)/.test(column.Type) })) };
      }
      await connection.commit();
      fs.writeFileSync(path.join(backup, 'database-before.json'), JSON.stringify(baseline, null, 2), { mode: 0o600 });
      console.log('PREFLIGHT_OK: production database and dependencies checked; B2B rows backed up.');
    } else if (mode === 'migrate') {
      const service = require(path.join(backend, 'services/b2b-excel.service.js'));
      await service.ensureB2bSchema(connection);
      const baseline = JSON.parse(fs.readFileSync(path.join(backup, 'database-before.json'), 'utf8'));
      function canonical(rows, columns) {
        return rows.map(row => JSON.stringify(columns.map(column => {
          const value = row[column.name];
          return column.numeric && value !== null ? service.decimalSum([value]) : value;
        }))).sort();
      }
      for (const table of tables) {
        const [rows] = await connection.query(`SELECT * FROM ${table}`);
        const prior = baseline[table];
        assert.equal(rows.length, prior?.count || 0, 'Row count changed: ' + table);
        if (prior) {
          const before = JSON.parse(fs.readFileSync(path.join(backup, table + '.json'), 'utf8'));
          assert.ok(JSON.stringify(canonical(rows, prior.columns)) === JSON.stringify(canonical(before, prior.columns)), 'Existing B2B data changed: ' + table);
        }
      }
      console.log('SCHEMA_OK: existing B2B records preserved.');
    } else if (mode === 'smoke') {
      const [[user]] = await connection.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
      assert.ok(user, 'No active super administrator');
      const jwt = require(require.resolve('jsonwebtoken', { paths: [backend] }));
      assert.ok(process.env.JWT_SECRET, 'Missing JWT configuration');
      const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '3m' });
      for (const endpoint of ['?page=1&pageSize=1', '/excel-rows?page=1&pageSize=1', '/options']) {
        const response = await fetch(`http://127.0.0.1:${process.env.PORT || '3000'}/api/b2b-orders${endpoint}`, {
          headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30000),
        });
        assert.equal(response.status, 200, 'B2B endpoint returned ' + response.status);
        const result = await response.json();
        assert.equal(result.code, 200);
        if (endpoint.startsWith('/excel-rows')) assert.equal(result.data.columns.length, 42);
      }
      console.log('API_OK: B2B list, 42-column detail and filters checked.');
    } else throw new Error('Unknown worker mode');
  } finally { await connection.end(); }
}

async function main() {
  assert.equal(process.platform, 'linux', 'Run in the server terminal');
  assert.equal(fs.realpathSync(process.cwd()), ROOT, 'Run from ' + ROOT);
  const payload = fs.realpathSync(__dirname);
  assert.equal(payload, ROOT + '/b2b-release-20261216', 'Upload beside release-manifest.json in b2b-release-20261216');
  const manifest = verifyPackage(payload);
  const backend = path.join(ROOT, 'backend');
  const processes = JSON.parse(pm2('jlist')).filter(p => p.name === NAME);
  assert.ok(processes.length > 0 && processes.every(p => p.pm2_env.status === 'online'), 'ERP process is not online');
  for (const p of processes) {
    assert.equal(fs.realpathSync(p.pm2_env.pm_cwd), backend, 'Unexpected service directory');
    assert.equal(fs.realpathSync(p.pm2_env.pm_exec_path), path.join(backend, 'app.js'), 'Unexpected entry file');
    assert.equal(p.pm2_env.APP_ENV || p.pm2_env.env?.APP_ENV, 'production', 'ERP must already use production settings');
  }
  const env = { ...process.env, ...processes[0].pm2_env.env };
  for (const [key, value] of Object.entries(processes[0].pm2_env)) {
    if (/^[A-Z][A-Z0-9_]*$/.test(key) && ['string', 'number'].includes(typeof value)) env[key] = String(value);
  }
  env.APP_ENV = 'production';
  const interpreter = processes[0].pm2_env.exec_interpreter;
  const node = interpreter && path.isAbsolute(interpreter) ? interpreter : process.execPath;
  assert.ok(fs.existsSync(path.join(backend, '.env.production')), 'Missing production configuration');
  const siteDir = '/www/server/panel/vhost/nginx';
  const configs = fs.readdirSync(siteDir).filter(name => name.endsWith('.conf')).map(name => fs.readFileSync(path.join(siteDir, name), 'utf8'));
  assert.ok(configs.some(config => /server_name\s+[^;]*\bwww\.geeksdom\.com\.cn\b[^;]*;/.test(config)
    && /\broot\s+["']?\/www\/wwwroot\/console-tpl\/frontend\/dist\/?["']?\s*;/.test(config)), 'Verify the production Nginx website root first');
  const initial = await fetch(`http://127.0.0.1:${env.PORT || '3000'}/api/health`, { signal: AbortSignal.timeout(5000) });
  assert.ok(initial.ok, 'ERP health check failed before release');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = safe(ROOT, 'deploy-backups/b2b-' + stamp);
  fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
  fs.chmodSync(backup, 0o700);
  const records = [];
  let changed = false;
  function run(mode) {
    const result = spawnSync(node, [__filename, '--worker', mode, ROOT, backup], { cwd: backend, env, stdio: 'inherit', timeout: 180000 });
    assert.ok(!result.error && result.status === 0, mode + ' failed');
  }
  try {
    run('preflight');
    for (const relative of [...BACKEND_FILES, 'frontend/dist']) {
      const target = safe(ROOT, relative);
      const present = fs.existsSync(target);
      records.push({ path: relative, present });
      if (present) {
        const output = path.join(backup, relative);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.cpSync(target, output, { recursive: true });
      }
    }
    const configBackup = path.join(backup, 'server-configuration');
    fs.mkdirSync(configBackup, { mode: 0o700 });
    for (const relative of ['.env.production', '.env', 'config/db.js', 'config/load-env.js']) {
      const source = safe(backend, relative);
      if (fs.existsSync(source)) {
        const output = path.join(configBackup, relative);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.copyFileSync(source, output); fs.chmodSync(output, 0o600);
      }
    }
    fs.writeFileSync(path.join(backup, 'files.json'), JSON.stringify(records, null, 2), { mode: 0o600 });
    changed = true;
    for (const relative of BACKEND_FILES) atomicCopy(safe(payload, relative), safe(ROOT, relative));
    run('migrate');
    pm2('restart', NAME);
    let healthy = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${env.PORT || '3000'}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (response.ok && (await response.json()).status === 'ok') { healthy = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert.ok(healthy, 'ERP health check failed after restart');
    run('smoke');
    const front = manifest.files.filter(file => file.path.startsWith('frontend/dist/') && file.path !== 'frontend/dist/index.html');
    for (const file of front) atomicCopy(safe(payload, file.path), safe(ROOT, file.path));
    atomicCopy(safe(payload, 'frontend/dist/index.html'), safe(ROOT, 'frontend/dist/index.html'));
    for (const file of manifest.files.filter(file => file.path.startsWith('frontend/dist/'))) {
      assert.equal(digest(fs.readFileSync(safe(ROOT, file.path))), file.sha256, 'Installed frontend checksum mismatch');
    }
    fs.writeFileSync(path.join(backup, 'result.json'), JSON.stringify({ release: manifest.release, completedAt: new Date().toISOString(), checks: 'passed', dataImported: false }, null, 2), { mode: 0o600 });
    console.log('RELEASE_OK: B2B code deployed; existing orders preserved; no new workbook imported.');
    console.log('BACKUP: ' + backup);
  } catch (error) {
    if (changed) {
      try { restoreCode(ROOT, backup, records); pm2('restart', NAME); console.error('PREVIOUS_CODE_RESTORED. Schema additions retained; existing orders were not replaced.'); }
      catch { console.error('RESTORE_NEEDS_ATTENTION. Use the backup below.'); }
    }
    console.error('BACKUP: ' + backup);
    throw error;
  }
}

if (require.main === module) {
  const task = process.argv[2] === '--worker' ? worker(process.argv[3], process.argv[4], process.argv[5]) : main();
  task.catch(error => {
    // Database errors may include SQL or connection details; retain only their code.
    console.error('RELEASE_FAILED: ' + (error.code || String(error.message).split('\n')[0]));
    process.exitCode = 1;
  });
}
module.exports = { verifyPackage, atomicCopy, restoreCode, safe };
