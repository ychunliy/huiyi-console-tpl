// Explicit manual integration check. Uses only the local huiyi_test database.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync, spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const { parseLingxingWorkbook, saveLingxingOrders } = require('../services/lingxing-excel.service');

async function main() {
  process.loadEnvFile(path.join(__dirname, '../.env'));
  assert.equal(process.env.DB_NAME, 'huiyi_test');
  assert.ok(['127.0.0.1', 'localhost'].includes(process.env.DB_HOST));
  const source = process.argv[2];
  if (!source) throw new Error('Specify an exported Lingxing XLSX file.');
  const buffer = fs.readFileSync(source);
  const parsed = parseLingxingWorkbook(buffer, path.basename(source));
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.skipped.length, 0);
  const connection = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true });
  let server;
  try {
    const backupDir = path.join(__dirname, '../../node_modules/.runtime/backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const backup = path.join(backupDir, `huiyi_test-orders-before-lingxing-${Date.now()}.sql`);
    const fd = fs.openSync(backup, 'wx');
    try {
      const dump = spawnSync('C:/Program Files/MySQL/MySQL Server 8.0/bin/mysqldump.exe', [
        `--host=${process.env.DB_HOST}`, `--port=${process.env.DB_PORT || 3306}`, `--user=${process.env.DB_USER}`,
        '--default-character-set=utf8mb4', '--single-transaction', '--set-gtid-purged=OFF', '--no-tablespaces', 'huiyi_test', 'orders',
      ], { env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD }, stdio: ['ignore', fd, 'pipe'], windowsHide: true });
      if (dump.status !== 0) throw new Error('Local backup failed; import aborted.');
    } finally { fs.closeSync(fd); }
    assert.ok(fs.statSync(backup).size > 1000);
    console.log('Local backup: ' + backup);

    const [before] = await connection.query('SELECT * FROM orders ORDER BY id');
    const matching = before.filter(row => row.platform === 'shopify' && parsed.orders.some(order => order.order_no === row.order_no));
    const financialFields = ['currency', 'total_amount', 'paid_amount', 'freight_amount', 'discount_amount', 'refund_amount', 'is_counted'];
    const expectedFinancial = (old, field) => {
      const incoming = parsed.orders.find(order => order.order_no === old.order_no);
      return ['currency', 'total_amount', 'paid_amount'].includes(field) && incoming[field] !== undefined
        ? incoming[field] : old[field];
    };
    const refreshedFields = ['shop_name', 'buyer_name', 'buyer_account', 'province', 'item_count', 'item_kind_count', 'order_status', 'status_code', 'order_time', 'fulfill_time', 'remark', 'sync_date'];
    function checkRefreshed(rows) {
      for (const old of matching) {
        const incoming = parsed.orders.find(order => order.order_no === old.order_no);
        const current = rows.find(row => row.id === old.id);
        for (const field of refreshedFields) {
          const value = incoming[field];
          const expected = value !== undefined && value !== null && value !== '' ? value : old[field];
          assert.deepEqual(current[field], expected, `${old.order_no}: latest valid ${field}`);
        }
      }
      const unaffected = row => !matching.some(old => old.id === row.id);
      assert.deepEqual(rows.filter(unaffected), before.filter(unaffected), 'Orders absent from the file stay unchanged');
    }
    // Test real SQL in a rollback-only transaction first.
    await connection.beginTransaction();
    const probe = parsed.orders.find(order => order.paid_amount !== undefined && matching.some(old => old.order_no === order.order_no));
    if (probe) {
      // Deliberately different values remain inside this rollback-only transaction.
      // Prove valid Excel values replace populated amounts and other order fields.
      await connection.query('UPDATE orders SET total_amount=?,paid_amount=?,currency=?,buyer_name=?,item_count=?,order_status=?,order_time=?,fulfill_time=? WHERE platform=? AND order_no=?', ['1.23', '0.00', probe.currency === 'EUR' ? 'USD' : 'EUR', probe.buyer_name ? 'integration-old-buyer' : null, 999, 'integration-old-status', '2000-01-01 00:00:00', probe.fulfill_time ? '2000-01-01 00:00:00' : matching.find(old => old.order_no === probe.order_no).fulfill_time, 'shopify', probe.order_no]);
    }
    const dryWrite = await saveLingxingOrders(null, parsed.orders, { connection });
    assert.equal(dryWrite.skipped, 0);
    if (probe) assert.ok(dryWrite.financialFilled >= 1, 'Excel replaces existing amount, zero and currency');
    const repeat = await saveLingxingOrders(null, parsed.orders, { connection });
    assert.equal(repeat.inserted, 0);
    assert.equal(repeat.updated, 0);
    assert.equal(repeat.unchanged, parsed.orders.length);
    const [after] = await connection.query('SELECT * FROM orders ORDER BY id');
    checkRefreshed(after);
    for (const old of matching) {
      const current = after.find(row => row.id === old.id);
      for (const field of financialFields) assert.deepEqual(current[field], expectedFinancial(old, field), `${old.order_no}: preserved or filled ${field}`);
    }
    assert.deepEqual(after.filter(row => row.platform !== 'shopify'), before.filter(row => row.platform !== 'shopify'));
    await connection.rollback();
    console.log(JSON.stringify({ rollbackTest: dryWrite, repeated: repeat, financialPreservation: true, otherPlatformsUnchanged: true }));

    // Launch a separate local test port; the user's existing dev process is untouched.
    server = spawn(process.execPath, ['app.js'], {
      cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: '3001' },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let ready = false;
    for (let tries = 0; tries < 50; tries++) {
      if (server.exitCode !== null) throw new Error('Integration backend exited.');
      try { const response = await fetch('http://127.0.0.1:3001/api/health', { signal: AbortSignal.timeout(1000) }); ready = response.ok; } catch (_) {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'Integration backend ready');
    const [[user]] = await connection.query('SELECT id, username, role, department_id FROM users WHERE status = 1 ORDER BY id LIMIT 1');
    assert.ok(user);
    const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: '2m' });
    async function upload() {
      const form = new FormData();
      form.set('range', 'all');
      form.append('files', new Blob([buffer]), path.basename(source));
      const response = await fetch('http://127.0.0.1:3001/api/orders/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(20000) });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(result.data.total, parsed.orders.length);
      assert.equal(result.data.failed, 0);
      assert.equal(result.data.skipped, 0);
      return result.data;
    }
    const first = await upload();
    const second = await upload();
    assert.equal(second.inserted, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, parsed.orders.length);
    const listResponse = await fetch('http://127.0.0.1:3001/api/orders?page=1&pageSize=10', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json();
    const [final] = await connection.query('SELECT * FROM orders ORDER BY id');
    assert.equal(final.length, before.length + first.inserted);
    assert.equal(list.data.total, final.filter(row => row.status_code === 'shipped').length);
    assert.ok(list.data.list.every(row => row.status_code === 'shipped'));
    checkRefreshed(final);
    assert.deepEqual(final.filter(row => row.platform !== 'shopify'), before.filter(row => row.platform !== 'shopify'));
    for (const old of matching) {
      const current = final.find(row => row.id === old.id);
      for (const field of financialFields) assert.deepEqual(current[field], expectedFinancial(old, field));
    }
    const [[sample]] = await connection.query('SELECT order_no,total_amount,paid_amount,currency FROM orders WHERE platform=? AND order_no=?', ['shopify', 'GR1674']);
    console.log(JSON.stringify({ firstImport: { inserted: first.inserted, updated: first.updated, unchanged: first.unchanged, financialFilled: first.financialFilled }, repeatedImport: { unchanged: second.unchanged }, totalOrders: list.data.total, latestOrder: list.data.list[0]?.order_no ?? null, sample }));
  } finally {
    if (server) server.kill();
    await connection.end();
  }
}

main().catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
