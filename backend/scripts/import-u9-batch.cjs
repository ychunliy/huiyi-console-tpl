const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const mode = process.argv[2];
const action = process.argv[3] || 'source';
const live = mode === 'production';
const root = live ? '/www/wwwroot/console-tpl/backend' : path.resolve(__dirname, '..');
const requireApp = createRequire(path.join(root, 'app.js'));
const { attachAccountingCurrencies, planCurrencyBackfill } = live
  ? require('./u9-accounting-currency.service.js') : requireApp('./services/u9-accounting-currency.service');
const tables = ['b2b_orders', 'b2b_order_items', 'b2b_import_files'];
const batchDir = path.resolve(process.argv[4] || __dirname);
const { sourceName, hash, expected, currencies, currencyHash, scope, createdAt, allowedMissingOrder } =
  JSON.parse(fs.readFileSync(path.join(batchDir, 'batch.json'), 'utf8'));
let directory, stage = 'validate', committed = false;

function readSource(excel) {
  const now = Date.now();
  const age = now - Date.parse(createdAt);
  assert.equal(scope.organization, '110');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now);
  assert.equal(scope.window.end, today);
  assert.equal(scope.window.start, new Date(Date.parse(today) - 89 * 86400000).toISOString().slice(0, 10));
  if (action !== 'verify') assert.ok(age >= -60000 && age < 1800000, 'Batch expired');
  assert.equal(sourceName, 'SO' + today.replaceAll('-', '') + '.xlsx');
  const bytes = fs.readFileSync(path.join(batchDir, sourceName));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  const orders = excel.parseB2bWorkbook(bytes, sourceName);
  assert.ok(currencies, 'Batch missing U9 accounting currencies');
  assert.equal(createHash('sha256').update(JSON.stringify(currencies)).digest('hex'), currencyHash, 'Batch currency checksum mismatch');
  attachAccountingCurrencies(orders, currencies);
  const items = orders.flatMap(order => order.items);
  assert.ok(orders.length && items.length);
  assert.deepEqual({ orders: orders.length, lines: items.length, quantity: excel.decimalSum(items.map(i => i.quantity)),
    amount: excel.decimalSum(items.map(i => i.tax_amount)) }, expected);
  for (const item of items) {
    const raw = JSON.parse(item.raw_data);
    assert.deepEqual(raw.headers, excel.COLUMNS.map(c => c.label));
    assert.equal(raw.values.length, 42);
    assert.ok(item.biz_date >= scope.window.start && item.biz_date <= scope.window.end && item.status === '已核准');
  }
  return { orders, items };
}

function productionEnv() {
  assert.equal(process.platform, 'linux');
  assert.ok(!fs.realpathSync(__dirname).startsWith('/www/wwwroot/'), 'Extract package outside website directories');
  const processes = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  const matches = processes.filter(p => p.name === 'console-backend');
  assert.ok(matches.length);
  for (const p of matches) {
    assert.equal(p.pm2_env.status, 'online');
    assert.equal(fs.realpathSync(p.pm2_env.pm_cwd), root);
    assert.equal(fs.realpathSync(p.pm2_env.pm_exec_path), path.join(root, 'app.js'));
    assert.equal(p.pm2_env.APP_ENV || p.pm2_env.env?.APP_ENV, 'production');
  }
  const env = matches[0].pm2_env;
  for (const [key, value] of Object.entries({ ...env.env, ...env })) {
    if (/^(APP_ENV|NODE_ENV|DB_[A-Z_]+|HOST|PORT|JWT_SECRET|MEDIA_SERVICE_[A-Z_]+)$/.test(key)
      && ['string', 'number'].includes(typeof value)) process.env[key] = String(value);
  }
}

function write(name, value) {
  const fd = fs.openSync(path.join(directory, name), 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

async function main() {
  assert.ok(['local', 'production'].includes(mode));
  assert.ok(['source','preflight','apply','verify','currency-preview','currency-backfill'].includes(action));
  const excel = requireApp('./services/b2b-excel.service');
  const { compareSnapshots, reconcileStoredData } = live ? require('./reconciliation.cjs') : requireApp('./services/b2b-reconciliation.service');
  const { orders, items } = readSource(excel);
  if (action === 'source') return console.log(JSON.stringify({ status: 'SOURCE_OK', ...expected, checkedCells: items.length * 42 }));
  if (live) productionEnv();
  requireApp('./config/load-env');
  assert.equal(process.env.DB_NAME, live ? 'console-backend' : 'huiyi_test');
  assert.ok(live || ['127.0.0.1','localhost','::1'].includes(process.env.DB_HOST));
  const c = await requireApp('mysql2/promise').createConnection({ host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306), database: process.env.DB_NAME, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, charset: 'utf8mb4', dateStrings: true });
  const cols = names => names.map(n => '\x60' + n + '\x60').join(',');
  const select = async (table, lock = '') => (await c.query('SELECT * FROM ' + table + lock))[0];
  async function getApi(endpoint, { allowMissing = false } = {}) {
    const [[user]] = await c.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
    assert.ok(user && process.env.JWT_SECRET,'API credentials unavailable');
    const token = requireApp('jsonwebtoken').sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '3m' });
    const response = await fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/' + endpoint,
      { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    if (allowMissing && response.status === 404) return null;
    assert.equal(response.status,200,'ERP API unavailable: ' + endpoint + ' HTTP ' + response.status);
    const json = await response.json(); assert.equal(json.code,200); return json.data;
  }
  async function apiSnapshot() {
    return [await getApi('b2b-orders?page=1&pageSize=1'), await getApi('b2b-orders/excel-rows?page=1&pageSize=1')];
  }
  async function reportSnapshot() {
    const data = await getApi('shop-stats?platform=b2b&currency=auto&rangeDays=all', { allowMissing: live });
    if (data === null) return null;
    const { selectedCurrency, currencies: options, totals, coverage } = data;
    return { selectedCurrency, options, totals: { orders: totals.orders, sales: totals.sales,
      aov: totals.aov, amountOrders: totals.amountOrders }, unknownCurrencyOrders: coverage.unknownCurrencyOrders,
      unassignedBOrders: coverage.unassignedBOrders };
  }
  async function currencyBackfill(apply) {
    stage = 'currency-preflight';
    const before = await reportSnapshot();
    const [[lock]] = await c.query("SELECT GET_LOCK('huiyi-b2b-replace',0) AS acquired");
    assert.equal(Number(lock.acquired),1);
    await c.beginTransaction(); inTransaction = true;
    const savedOrders = await select(tables[0], ' FOR UPDATE');
    const savedItems = await select(tables[1], ' FOR UPDATE');
    if (!before) {
      const [list, rows] = await apiSnapshot();
      assert.equal(Number(list.total), savedOrders.length);
      assert.equal(Number(rows.total), savedItems.length);
      assert.equal(excel.decimalSum([list.summary.amount]), excel.decimalSum(savedOrders.map(o => o.total_amount)));
    }
    const plan = planCurrencyBackfill(orders, savedOrders, savedItems, excel.decimalSum);
    const summary = { orders: savedOrders.length, updates: plan.updates.length, unmatched: plan.unmatched.length,
      matchedCurrencies: plan.byCurrency };
    if (!apply || !summary.updates) {
      await c.rollback(); inTransaction = false;
      return console.log(JSON.stringify({status:apply ? 'NO_CURRENCY_UPDATES' : 'CURRENCY_PREVIEW', ...summary,
        report:before, reportEndpointAvailable:!!before}));
    }
    stage = 'currency-backup';
    directory = fs.mkdtempSync(path.join(batchDir,'currency-backup-'));
    write('before.json', {sourceName, hash, currencyHash, database: process.env.DB_NAME, summary, plan});
    stage = 'currency-update';
    for (const update of plan.updates) {
      const [result] = await c.query(
        'UPDATE b2b_orders SET currency=? WHERE id=? AND order_no=? AND currency <=> ?',
        [update.currency, update.id, update.orderNumber, update.before]);
      assert.equal(result.affectedRows, 1, 'Order changed during currency backfill');
    }
    const afterOrders = await select(tables[0]);
    const changed = new Map(plan.updates.map(o => [String(o.id), o.currency]));
    const previous = new Map(savedOrders.map(o => [String(o.id), o]));
    assert.equal(afterOrders.length, savedOrders.length);
    for (const row of afterOrders) {
      const old = previous.get(String(row.id));
      assert.ok(old);
      assert.equal(row.currency, changed.has(String(row.id)) ? changed.get(String(row.id)) : old.currency);
      assert.equal(row.total_amount, old.total_amount, 'Order amount changed during currency backfill');
    }
    stage = 'currency-commit';
    await c.commit(); inTransaction = false; committed = true;
    stage = 'currency-verify';
    const stored = await select(tables[0]);
    assert.equal(stored.length, savedOrders.length);
    assert.equal(stored.filter(o => changed.get(String(o.id)) === o.currency && changed.has(String(o.id))).length, plan.updates.length);
    const report = await reportSnapshot();
    assert.equal(!!report, !!before, 'Report endpoint availability changed during currency backfill');
    if (report) {
      assert.equal(report.totals.orders, before.totals.orders);
      assert.equal(report.unassignedBOrders, before.unassignedBOrders);
    }
    if (report?.totals.orders) {
      assert.ok(report.totals.amountOrders && Number.isFinite(report.totals.sales) && Number.isFinite(report.totals.aov),
        'Report still has no eligible amounts after currency backfill');
    }
    const result = {status:'CURRENCY_VERIFIED', committed, backup:directory, ...summary, report,
      reportEndpointAvailable:!!report};
    write('result.json', result);
    return console.log(JSON.stringify(result));
  }
  async function verify() {
    const result = reconcileStoredData(orders, await select(tables[0]), await select(tables[1]), scope);
    const files = await select(tables[2]);
    assert.equal(files.length,1);
    assert.equal(files[0].file_hash,hash);
    assert.deepEqual(JSON.parse(files[0].source_data),orders.source);
    const [list, rows] = await apiSnapshot();
    assert.equal(Number(list.total),expected.orders); assert.equal(Number(rows.total),expected.lines);
    assert.equal(excel.decimalSum([list.summary.quantity]),expected.quantity);
    assert.equal(excel.decimalSum([list.summary.amount]),expected.amount);
    assert.equal(rows.columns.length,42);
    assert.equal(rows.files.length,1); assert.equal(rows.files[0].name,sourceName);
    return result;
  }
  let inTransaction = false;
  try {
    stage = 'preflight';
    const [engines] = await c.query('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?)',tables);
    assert.equal(engines.length,3); assert.ok(engines.every(r => r.ENGINE === 'InnoDB'));
    if (action === 'currency-preview' || action === 'currency-backfill') return await currencyBackfill(action === 'currency-backfill');
    if (action === 'verify') return console.log(JSON.stringify({status:'VERIFIED',...await verify()}));
    const [list, rows] = await apiSnapshot();
    const [[counts]] = await c.query('SELECT (SELECT COUNT(*) FROM b2b_orders) AS orders,(SELECT COUNT(*) FROM b2b_order_items) AS line_count');
    assert.equal(Number(list.total),Number(counts.orders)); assert.equal(Number(rows.total),Number(counts.line_count));
    if (action === 'preflight') return console.log(JSON.stringify({status:'PREFLIGHT_OK',current:counts,expected}));
    stage = 'backup';
    directory = fs.mkdtempSync(path.join(batchDir,'backup-'));
    const [[lock]] = await c.query("SELECT GET_LOCK('huiyi-b2b-replace',0) AS acquired");
    assert.equal(Number(lock.acquired),1);
    await c.beginTransaction(); inTransaction = true;
    const before = {};
    for (const table of tables) { before[table] = await select(table,' FOR UPDATE'); write(table + '.json',before[table]); }
    assert.equal(before[tables[0]].length,Number(counts.orders));
    assert.equal(before[tables[1]].length,Number(counts.line_count));
    const changes = compareSnapshots(before[tables[1]],items,scope);
    const dates = new Map(before[tables[0]].map(o => [o.order_no,String(o.biz_date).slice(0,10)]));
    const incomingOrderNumbers = new Set(orders.map(order => order.order_no));
    for (const {key} of changes.removed) {
      const [, orderNumber] = JSON.parse(key);
      const date = dates.get(orderNumber);
      const allowedRemoval = orderNumber === allowedMissingOrder && !incomingOrderNumbers.has(orderNumber);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(date) && (date < scope.window.start || allowedRemoval),
        `Existing in-range row missing from workbook: ${orderNumber}`);
    }
    write('changes.json',changes);
    const existingCurrencies = new Map(before[tables[0]].map(o => [o.order_no, o.currency]));
    const sameCurrencies = orders.length === existingCurrencies.size && orders.every(o => existingCurrencies.get(o.order_no) === o.currency);
    if (before[tables[2]].length === 1 && before[tables[2]][0].file_hash === hash && sameCurrencies && !changes.changed.length && !changes.removed.length && !changes.added.length) {
      await c.rollback();
      inTransaction = false;
      await verify();
      console.log(JSON.stringify({status:'ALREADY_CURRENT', committed, backup:directory, ...expected}));
      return;
    }
    write('backup-manifest.json',{source:sourceName,hash,database:process.env.DB_NAME,time:new Date().toISOString(),scope,counts});
    stage = 'replace';
    for (const table of [tables[1],tables[0],tables[2]]) {
      const [result] = await c.query('DELETE FROM ' + table);
      assert.equal(result.affectedRows,before[table].length);
    }
    async function insert(table, columns, records) {
      for (let i = 0; i < records.length; i += 100)
        await c.query('INSERT INTO ' + table + ' (' + cols(columns) + ') VALUES ?', [records.slice(i,i+100)]);
    }
    await insert(tables[0],excel.ORDER_FIELDS,orders.map(o => excel.ORDER_FIELDS.map(f => o[f] ?? null)));
    const savedOrders = await select(tables[0]);
    const ids = new Map(savedOrders.map(o => [o.order_no,o.id]));
    await insert(tables[1],['order_id',...excel.ITEM_FIELDS],items.map(i => [ids.get(i.order_no),...excel.ITEM_FIELDS.map(f => i[f] ?? null)]));
    await insert(tables[2],['file_hash','file_name','source_data'],[[hash,sourceName,JSON.stringify(orders.source)]]);
    const precommit = reconcileStoredData(orders,savedOrders,await select(tables[1]),scope);
    write('precommit.json',precommit);
    stage = 'commit';
    await c.commit(); inTransaction = false; committed = true;
    write('committed.json',{committed,...expected});
    stage = 'postcommit';
    const result = await verify();
    write('verified.json',{committed,liveApiVerified:true,...result});
    console.log(JSON.stringify({status:'VERIFIED',committed,backup:directory,...expected,checkedCells:items.length*42}));
  } catch (error) {
    if (inTransaction) await c.rollback();
    throw error;
  } finally { await c.end(); }
}
main().catch(error => {
  const reason = error.code === 'ERR_ASSERTION' ? String(error.message).split('\n')[0]
    : error.cause?.code || error.code || error.name;
  console.error(JSON.stringify({status:'FAILED',stage,committed,backup:directory,reason,location:error.stack.split('\n').find(x=>x.includes('import-u9-batch.cjs'))}));
  process.exitCode = 1;
});
