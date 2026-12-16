// Server-only import of the exact authorized workbook into an empty B2B dataset.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');
const ROOT = '/www/wwwroot/console-tpl';
const BACKEND = ROOT + '/backend';
const NAME = 'console-backend';
const TABLES = ['b2b_orders', 'b2b_order_items', 'b2b_import_files'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function verifyBundle(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'import-manifest.json'), 'utf8'));
  assert.equal(manifest.release, 'b2b-import-20261216');
  assert.equal(manifest.source.name, 'SO20261216.xlsx');
  assert.deepEqual(Object.keys(manifest.files).sort(), ['SO20261216.xlsx', 'import-b2b-20261216.cjs', 'reconciliation.cjs']);
  for (const [name, hash] of Object.entries(manifest.files)) {
    assert.equal(sha256(fs.readFileSync(path.join(directory, name))), hash, 'Package checksum mismatch: ' + name);
  }
  assert.equal(manifest.files['SO20261216.xlsx'], manifest.source.sha256);
  assert.equal(manifest.expected.orders, 1368);
  assert.equal(manifest.expected.lines, 3357);
  assert.equal(manifest.expected.quantity, '290955');
  assert.equal(manifest.expected.amount, '5289691.03');
  return manifest;
}

function readSource(directory, manifest, excel, XLSX) {
  const buffer = fs.readFileSync(path.join(directory, manifest.source.name));
  const orders = excel.parseB2bWorkbook(buffer, manifest.source.name);
  const items = orders.flatMap(order => order.items);
  const actual = { orders: orders.length, lines: items.length,
    quantity: excel.decimalSum(orders.map(order => order.item_count)),
    amount: excel.decimalSum(orders.map(order => order.total_amount)) };
  assert.deepEqual(actual, manifest.expected, 'Workbook counts or totals differ');
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  let checked = 0;
  for (const sheet of orders.source.sheets) {
    assert.deepEqual(sheet.headers, excel.COLUMNS.map(column => column.label));
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheet.name], { header: 1, raw: true, defval: null, blankrows: true });
    const headerIndex = matrix.findIndex(row => row.includes('单据编号行'));
    assert.ok(headerIndex >= 0);
    const headers = matrix[headerIndex];
    const byRow = new Map(items.filter(item => JSON.parse(item.raw_data).sheet === sheet.name).map(item => [item.source_row, item]));
    let count = 0;
    for (let i = headerIndex + 1; i < matrix.length; i++) {
      const row = matrix[i];
      if (!(row[headers.indexOf('单据编号行')] || row[headers.indexOf('单据编号')])) continue;
      const item = byRow.get(i + 1);
      assert.ok(item, 'Source row missing');
      assert.ok(JSON.stringify(JSON.parse(item.raw_data).values) === JSON.stringify(sheet.headers.map(label => row[headers.indexOf(label)] ?? null)), 'Source cell mismatch');
      count++;
    }
    assert.equal(count, sheet.rows);
    checked += count * sheet.headers.length;
  }
  assert.equal(checked, 140994);
  return { orders, items, actual, checked };
}

async function importEmptyDatabase(connection, source, manifest, excel, reconcile, reportDirectory) {
  let transaction = false;
  const [[lock]] = await connection.query("SELECT GET_LOCK('b2b-first-import-20261216',0) AS acquired");
  assert.equal(Number(lock.acquired), 1, 'Another importer is running');
  try {
    const [engines] = await connection.query('SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?)', TABLES);
    assert.equal(engines.length, 3, 'B2B schema must already be deployed');
    assert.ok(engines.every(table => table.engine === 'InnoDB'), 'Import requires transactional InnoDB tables');
    await connection.beginTransaction(); transaction = true;
    const before = {};
    for (const table of TABLES) {
      const [rows] = await connection.query(`SELECT * FROM ${table} FOR UPDATE`);
      before[table] = rows;
      fs.writeFileSync(path.join(reportDirectory, table + '-before.json'), JSON.stringify(rows), { mode: 0o600 });
    }
    if (TABLES.some(table => before[table].length)) {
      // A retry is allowed only when the complete dataset already matches exactly.
      const file = before.b2b_import_files;
      assert.ok(file.length === 1 && file[0].file_hash === manifest.source.sha256 && file[0].file_name === manifest.source.name,
        'B2B database is not empty; import stopped without changing existing data');
      assert.equal(JSON.stringify(JSON.parse(file[0].source_data)), JSON.stringify(source.orders.source), 'Existing source metadata differs');
      const verification = reconcile(source.orders, before.b2b_orders, before.b2b_order_items, { organization: '110' });
      await connection.rollback(); transaction = false;
      return { status: 'ALREADY_IMPORTED', committed: false, source: manifest.source.name, ...verification };
    }
    for (let offset = 0; offset < source.orders.length; offset += 100) {
      const rows = source.orders.slice(offset, offset + 100).map(order => excel.ORDER_FIELDS.map(field => order[field] ?? null));
      await connection.query(`INSERT INTO b2b_orders (${excel.ORDER_FIELDS.map(field => '`' + field + '`').join(',')}) VALUES ?`, [rows]);
    }
    const [savedOrders] = await connection.query('SELECT * FROM b2b_orders');
    const byOrder = new Map(savedOrders.map(order => [order.order_no, order.id]));
    for (let offset = 0; offset < source.items.length; offset += 100) {
      const rows = source.items.slice(offset, offset + 100).map(item => [byOrder.get(item.order_no), ...excel.ITEM_FIELDS.map(field => item[field] ?? null)]);
      await connection.query(`INSERT INTO b2b_order_items (order_id,${excel.ITEM_FIELDS.map(field => '`' + field + '`').join(',')}) VALUES ?`, [rows]);
    }
    await connection.query('INSERT INTO b2b_import_files (file_hash,file_name,source_data) VALUES (?,?,?)',
      [manifest.source.sha256, manifest.source.name, JSON.stringify(source.orders.source)]);
    const [savedItems] = await connection.query('SELECT * FROM b2b_order_items');
    const verification = reconcile(source.orders, savedOrders, savedItems, { organization: '110' });
    const report = { status: 'IMPORT_OK', committed: false, source: manifest.source.name, sha256: manifest.source.sha256,
      mode: 'plain-insert-into-empty-b2b-tables', ...verification };
    fs.writeFileSync(path.join(reportDirectory, 'precommit.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
    await connection.commit(); transaction = false;
    return { ...report, committed: true };
  } catch (error) {
    if (transaction) await connection.rollback();
    throw error;
  } finally { await connection.query("SELECT RELEASE_LOCK('b2b-first-import-20261216')"); }
}

async function worker(mode, reportDirectory) {
  const manifest = verifyBundle(__dirname);
  const serverRequire = createRequire(BACKEND + '/app.js');
  serverRequire('./config/load-env');
  assert.equal(process.env.APP_ENV, 'production');
  assert.equal(process.env.DB_NAME, 'console-backend', 'Wrong production database');
  const serviceFile = BACKEND + '/services/b2b-excel.service.js';
  assert.equal(sha256(fs.readFileSync(serviceFile)), manifest.deployedServiceHash, 'Deployed B2B service differs from verified release');
  const excel = serverRequire('./services/b2b-excel.service');
  const { reconcileStoredData } = require('./reconciliation.cjs');
  const source = readSource(__dirname, manifest, excel, serverRequire('xlsx'));
  if (mode === 'source') { console.log('SOURCE_OK: exact workbook verified; 1368 orders / 3357 lines / 42 fields.'); return; }
  const connection = await serverRequire('mysql2/promise').createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME, charset: 'utf8mb4', dateStrings: true,
  });
  try {
    const [[db]] = await connection.query('SELECT DATABASE() AS name');
    assert.equal(db.name, 'console-backend');
    if (mode === 'import') {
      const report = await importEmptyDatabase(connection, source, manifest, excel, reconcileStoredData, reportDirectory);
      fs.writeFileSync(path.join(reportDirectory, 'import-result.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
      console.log(report.status + ': 1368 orders / 3357 lines / amount 5289691.03; reconciliation passed.');
    } else if (mode === 'verify') {
      const [orders] = await connection.query('SELECT * FROM b2b_orders');
      const [items] = await connection.query('SELECT * FROM b2b_order_items');
      const report = reconcileStoredData(source.orders, orders, items, { organization: '110' });
      const [[user]] = await connection.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
      assert.ok(user && process.env.JWT_SECRET, 'No administrator for API verification');
      const token = serverRequire('jsonwebtoken').sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '3m' });
      const call = async endpoint => {
        const response = await fetch(`http://127.0.0.1:${process.env.PORT || '3000'}/api/b2b-orders${endpoint}`,
          { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30000) });
        assert.equal(response.status, 200, 'Order API verification failed');
        const json = await response.json(); assert.equal(json.code, 200); return json.data;
      };
      const list = await call('?page=1&pageSize=1');
      const rows = await call('/excel-rows?page=1&pageSize=1');
      assert.equal(Number(list.total), 1368); assert.equal(Number(rows.total), 3357);
      assert.equal(excel.decimalSum([list.summary.amount]), '5289691.03');
      assert.equal(excel.decimalSum([list.summary.quantity]), '290955');
      assert.equal(rows.columns.length, 42);
      assert.equal(rows.files.length, 1); assert.equal(rows.files[0].name, manifest.source.name);
      fs.writeFileSync(path.join(reportDirectory, 'verified-result.json'), JSON.stringify({ ...report, liveApiVerified: true }, null, 2), { mode: 0o600 });
      console.log('VERIFIED_OK: live API and all 140994 original cells match the workbook.');
    } else throw new Error('Unknown import mode');
  } finally { await connection.end(); }
}

async function main() {
  assert.equal(process.platform, 'linux', 'Run from the production server terminal');
  assert.equal(fs.realpathSync(process.cwd()), ROOT);
  assert.equal(fs.realpathSync(__dirname), ROOT + '/b2b-import-20261216');
  verifyBundle(__dirname);
  const pm2 = (...args) => execFileSync('pm2', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const processes = JSON.parse(pm2('jlist')).filter(process => process.name === NAME);
  assert.ok(processes.length && processes.every(process => process.pm2_env.status === 'online'), 'ERP process must be online');
  for (const process of processes) {
    assert.equal(fs.realpathSync(process.pm2_env.pm_cwd), BACKEND);
    assert.equal(fs.realpathSync(process.pm2_env.pm_exec_path), BACKEND + '/app.js');
    assert.equal(process.pm2_env.APP_ENV || process.pm2_env.env?.APP_ENV, 'production');
  }
  const env = { ...process.env, ...processes[0].pm2_env.env };
  for (const [key, value] of Object.entries(processes[0].pm2_env)) {
    if (/^[A-Z][A-Z0-9_]*$/.test(key) && ['string', 'number'].includes(typeof value)) env[key] = String(value);
  }
  env.APP_ENV = 'production';
  const interpreter = processes[0].pm2_env.exec_interpreter;
  const node = interpreter && path.isAbsolute(interpreter) ? interpreter : process.execPath;
  const reportDirectory = ROOT + '/deploy-backups/b2b-import-' + new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(reportDirectory, { recursive: true, mode: 0o700 });
  function run(mode) {
    const result = spawnSync(node, [__filename, '--worker', mode, reportDirectory], { cwd: BACKEND, env, stdio: 'inherit', timeout: 180000 });
    assert.ok(!result.error && result.status === 0, mode + ' failed; inspect report directory');
  }
  run('source');
  let restartRequired = false;
  try {
    restartRequired = true;
    pm2('stop', NAME);
    run('import');
  } finally {
    if (restartRequired) {
      try { pm2('restart', NAME); }
      catch { console.error('ERP_RESTART_FAILED: run pm2 restart console-backend'); throw new Error('ERP restart needs attention'); }
    }
  }
  let healthy = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${env.PORT || '3000'}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await response.json()).status === 'ok') { healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(healthy, 'Import may be committed; ERP health check needs attention');
  run('verify');
  console.log('IMPORT_COMPLETE: refresh the online B2B orders page.');
  console.log('REPORT: ' + reportDirectory);
}

if (require.main === module) {
  const task = process.argv[2] === '--worker' ? worker(process.argv[3], process.argv[4]) : main();
  task.catch(error => {
    // Avoid outputting SQL, original cells, process configuration, or authentication data.
    console.error('IMPORT_FAILED: ' + (error.code || (error.name === 'AssertionError' ? String(error.message).split('\n')[0] : error.name)));
    if (fs.existsSync(ROOT + '/deploy-backups')) console.error('Inspect the latest deploy-backups/b2b-import-* reports before retrying.');
    process.exitCode = 1;
  });
}
module.exports = { verifyBundle, readSource, importEmptyDatabase };
