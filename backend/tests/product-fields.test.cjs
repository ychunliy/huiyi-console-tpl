const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const ExcelJS = require('exceljs');
const { fields, layouts } = require('../config/product-fields.json');
const { productColumns, productValues, productChanges, productFilter } = require('../services/product-fields');
const ensureProductFields = require('../db/ensure-product-fields');

test('SKU layouts retain sheet-specific column order, weights and header punctuation', () => {
  const keys = new Set();
  assert.equal(Object.keys(layouts).length, 9);
  for (const name of Object.keys(layouts)) {
    const columns = productColumns(name);
    const count = name === '单品系列' ? 54 : /^(ST06|CZ|GT)/.test(name) ? 50 : 53;
    assert.equal(columns.length, count);
    assert.equal(new Set(columns.map(c => c.key)).size, count);
    assert.deepEqual(columns.slice(0, 8).map(c => c.header),
      ['SKU', '系列', '系列编号', '产品编号', '产品图片', '中国 (￥)', '美国（USD）', '欧洲（€）']);
    for (const column of columns) keys.add(column.key);
    assert.equal(columns.some(c => c.key === 'whole_box_weight'), count === 50);
    assert.equal(columns.some(c => c.key === 'sort_order'), count === 54);
  }
  assert.equal(keys.size, 55);
  assert.deepEqual(new Set(Object.keys(fields)), keys);
  assert.deepEqual(productColumns('自定义'), productColumns());
  assert.equal(productColumns('单品系列')[25].header, '大箱毛重 (KG)');
  assert.equal(productColumns('Air')[30].header, '大箱毛重（KG）');
  assert.equal(productColumns('Pro系列三星孔专用')[15].key, 'standard_config');
});

test('saving preserves zero, leading zeros, numbered fields and does not overwrite absent fields', () => {
  assert.deepEqual(productValues({ sku: '00001', cost1: 0, innerBoxNetWeight: 0, outerBoxGrossWeight: '0.12345',
    parentRecord: '00009', sortOrder: '01', remark2: '', suggestedPrice1: '0', departmentId: 12, createdBy: 1 }), {
    sku: '00001', cost_1: 0, inner_box_net_weight: 0, outer_box_gross_weight: '0.12345',
    parent_record: '00009', sort_order: '01', remark_2: null, suggested_price_1: '0'
  });
});

test('empty and legacy image formats do not rewrite products; real deletions and order changes do', () => {
  const a = '/uploads/a.png', b = '/uploads/b.jpg';
  for (const old of [null, '', '[]', '[ ]']) {
    for (const value of ['', '[]', null]) {
      assert.deepEqual(productChanges({ brandPackageImage: value }, { brand_package_image: old }), {});
    }
  }
  const current = { product_image: `${a}, ${b}`, sku: '0001', outer_box_qty: 0, remark: '' };
  assert.deepEqual(productChanges({ productImage: JSON.stringify([a, b]), sku: '0001', outerBoxQty: '0', remark: '' }, current), {});
  assert.deepEqual(productChanges({ productImage: '', sku: '1' }, current), { product_image: null, sku: '1' });
  assert.deepEqual(productChanges({ productImage: JSON.stringify([b, a]) }, current), { product_image: JSON.stringify([b, a]) });
});

test('existing product tables receive only missing fields and repeat startup does not alter them', async () => {
  const columns = new Set(['whole_box_weight', 'inner_box_net_weight']);
  let alters = 0;
  const db = { async query(sql) {
    if (sql === 'SHOW COLUMNS FROM products') return [[...columns].map(Field => ({ Field }))];
    assert.match(sql, /^ALTER TABLE products ADD COLUMN /);
    assert.doesNotMatch(sql, /DROP|UPDATE|DELETE|inner_box_net_weight|whole_box_weight/i);
    for (const match of sql.matchAll(/ADD COLUMN (\w+)/g)) columns.add(match[1]);
    alters++;
  } };
  await ensureProductFields(db);
  await ensureProductFields(db);
  assert.equal(alters, 1);
  assert.equal(columns.size, 7);
});

test('售价只筛选所选币种，支持单边、零元、含边界和按数值比较的人民币文本', () => {
  const filter = query => productFilter({ query, user: { role: 'super_admin' } });
  assert.deepEqual(filter({ currency: 'USD', minPrice: '0' }), {
    whereSql: 'WHERE p.usd_price >= ?', params: [0]
  });
  assert.deepEqual(filter({ currency: 'EUR', minPrice: '', maxPrice: '29.99' }), {
    whereSql: 'WHERE p.eur_price <= ?', params: [29.99]
  });
  const cny = filter({ currency: 'CNY', minPrice: '99', maxPrice: '139' });
  assert.match(cny.whereSql, /REGEXP.*CAST\(TRIM\(p.china_retail_price\) AS DECIMAL.*BETWEEN \? AND \?/s);
  assert.deepEqual(cny.params, [99, 139]);
  assert.deepEqual(filter({ currency: 'USD' }), { whereSql: '', params: [] });
});

test('售价筛选拒绝无币种、任意列名、非法金额和颠倒的区间', () => {
  for (const query of [{ minPrice: '0' }, { currency: 'cost', maxPrice: '5' },
    { currency: 'USD', minPrice: '4', maxPrice: '3' },
    ...['-1', '0.001', '1e2', 'abc', ['12'], '1 OR 1=1'].map(v => ({ currency: 'EUR', minPrice: v }))]) {
    assert.ok(productFilter({ query, user: { role: 'super_admin' } }).error);
  }
});

test('Excel export respects list filters and department, with the same columns and values', async () => {
  const req = { user: { role: 'admin', id: 3 }, query: { series: '单品系列', keyword: 'KC',
    productStatus: '在线产品', currency: 'USD', minPrice: '26.99', maxPrice: '26.99' } };
  const { whereSql, params } = productFilter(req);
  assert.match(whereSql, /p.department_id = \(SELECT department_id FROM users WHERE id = \?\)/);
  assert.match(whereSql, /p.product_status = \? AND p.series = \? AND p.usd_price BETWEEN \? AND \?/);
  assert.deepEqual(params, [3, '%KC%', '%KC%', '在线产品', '单品系列', 26.99, 26.99]);
  const db = { async query(sql, values) {
    if (sql.startsWith('CREATE TABLE')) return [[]];
    if (sql.includes('FROM product_field_account_links')) return [[]];
    if (sql.includes('SELECT target_type, rules_json')) {
      return [[{ target_type: 'department', rules_json: JSON.stringify(Object.fromEntries(productColumns(req.query.series).map(c => [c.key, 'download']))) }]];
    }
    assert.ok(sql.includes(whereSql));
    assert.deepEqual(values, params);
    return [[{ sku: '001', inner_box_net_weight: 0, outer_box_gross_weight: 1.234, sort_order: '01', parent_record: '0002' }]];
  } };
  const dbPath = require.resolve('../config/db');
  const original = require.cache[dbPath];
  require.cache[dbPath] = { exports: db };
  const { exportProducts } = require('../controllers/export.controller');
  if (original) require.cache[dbPath] = original;
  else delete require.cache[dbPath];
  const res = new PassThrough();
  res.setHeader = () => {};
  const chunks = [];
  res.on('data', chunk => chunks.push(chunk));
  await exportProducts(req, res);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  const sheet = workbook.worksheets[0];
  assert.deepEqual(sheet.getRow(1).values.slice(1), productColumns(req.query.series).map(c => c.header));
  assert.deepEqual([1, 23, 26, 32, 54].map(index => sheet.getRow(2).getCell(index).value), ['001', 0, 1.234, '01', '0002']);
});
