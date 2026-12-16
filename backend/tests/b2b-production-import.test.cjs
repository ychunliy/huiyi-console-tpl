const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('../node_modules/jszip');
const XLSX = require('../node_modules/xlsx');
const excel = require('../services/b2b-excel.service');
const { reconcileStoredData } = require('../services/b2b-reconciliation.service');
const { verifyBundle, readSource, importEmptyDatabase } = require('../../deploy/import-b2b-20261216.cjs');

function fixture() {
  const row = excel.COLUMNS.map(() => null);
  Object.assign(row, { 2: '已核准', 7: 'SO-TEST-1', 9: '2026-12-16', 10: 10, 18: 2, 25: 10.005, 27: '测试备注' });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([excel.COLUMNS.map(column => column.label), row]), '销售订单');
  const orders = excel.parseB2bWorkbook(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'SO20261216.xlsx');
  return { orders, items: orders.flatMap(order => order.items) };
}

function fakeConnection(initial = {}, corrupt = false) {
  const tables = { b2b_orders: [], b2b_order_items: [], b2b_import_files: [], ...initial };
  let backup;
  const state = { tables, commits: 0, rollbacks: 0, insertions: 0, queries: [] };
  state.beginTransaction = async () => { backup = structuredClone(tables); };
  state.commit = async () => { state.commits++; backup = null; };
  state.rollback = async () => {
    state.rollbacks++;
    if (backup) for (const table of Object.keys(tables)) tables[table] = backup[table];
    backup = null;
  };
  state.query = async (sql, parameters) => {
    state.queries.push(sql);
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
    if (sql.includes('information_schema.TABLES')) return [Object.keys(tables).map(name => ({ name, engine: 'InnoDB' }))];
    const select = sql.match(/^SELECT \* FROM (b2b_\w+)/);
    if (select) return [structuredClone(tables[select[1]])];
    const insert = sql.match(/^INSERT INTO (b2b_\w+) \(([^)]+)\)/);
    if (insert) {
      state.insertions++;
      const fields = insert[2].replace(/`/g, '').split(',');
      const rows = insert[1] === 'b2b_import_files' ? [parameters] : parameters[0];
      for (const values of rows) {
        const row = Object.fromEntries(fields.map((field, index) => [field, values[index]]));
        row.id = tables[insert[1]].length + 1;
        if (corrupt && insert[1] === 'b2b_order_items') row.quantity = 999;
        tables[insert[1]].push(row);
      }
      return [{ affectedRows: rows.length }];
    }
    throw new Error('Unexpected SQL: ' + sql);
  };
  return state;
}

const manifest = { source: { name: 'SO20261216.xlsx', sha256: 'test-source-hash' } };
async function withDirectory(action) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'b2b-production-import-'));
  try { await action(directory); }
  finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

test('空库采用普通INSERT，逐字段核对后提交；重复运行只核对不写入', () => withDirectory(async directory => {
  const source = fixture();
  const connection = fakeConnection();
  const result = await importEmptyDatabase(connection, source, manifest, excel, reconcileStoredData, directory);
  assert.equal(result.committed, true);
  assert.equal(result.checkedCells, 42);
  assert.equal(connection.commits, 1);
  assert.ok(connection.queries.every(sql => !/\bDELETE\b|\bUPDATE\b|\bREPLACE\b|\bTRUNCATE\b/i.test(sql.replace('FOR UPDATE', ''))));
  const insertions = connection.insertions;
  const again = await importEmptyDatabase(connection, source, manifest, excel, reconcileStoredData, directory);
  assert.equal(again.status, 'ALREADY_IMPORTED');
  assert.equal(connection.insertions, insertions);
  assert.equal(connection.commits, 1);
}));

test('已有其他B端订单时停止，原数据完整保留', () => withDirectory(async directory => {
  const source = fixture();
  const old = [{ id: 9, order_no: 'OLD-ORDER' }];
  const connection = fakeConnection({ b2b_orders: structuredClone(old) });
  await assert.rejects(importEmptyDatabase(connection, source, manifest, excel, reconcileStoredData, directory), /not empty/);
  assert.deepEqual(connection.tables.b2b_orders, old);
  assert.equal(connection.insertions, 0);
  assert.equal(connection.rollbacks, 1);
}));

test('入库字段异常即回滚，禁止提交部分数据', () => withDirectory(async directory => {
  const connection = fakeConnection({}, true);
  await assert.rejects(importEmptyDatabase(connection, fixture(), manifest, excel, reconcileStoredData, directory));
  assert.equal(connection.commits, 0);
  assert.equal(connection.rollbacks, 1);
  assert.ok(Object.values(connection.tables).every(rows => rows.length === 0));
}));

test('真实导入包完整校验，全部原始单元格独立核对通过，篡改文件会被拒绝', () => withDirectory(async directory => {
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(__dirname, '../../deploy/huiyi-b2b-import-20261216.zip')));
  for (const file of Object.values(zip.files)) {
    assert.ok(!file.name.includes('/') && !file.dir);
    fs.writeFileSync(path.join(directory, file.name), await file.async('nodebuffer'));
  }
  const bundle = verifyBundle(directory);
  const source = readSource(directory, bundle, excel, XLSX);
  assert.equal(source.checked, 140994);
  fs.appendFileSync(path.join(directory, 'reconciliation.cjs'), '\n// altered');
  assert.throws(() => verifyBundle(directory), /checksum mismatch/);
}));
