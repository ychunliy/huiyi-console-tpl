const assert = require('node:assert/strict');
const { COLUMNS, ORDER_FIELDS, ITEM_FIELDS, decimalSum } = require('./b2b-excel.service');

function decimal(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(value))) throw new Error('金额或数量格式无效');
  return decimalSum([value]);
}

function rawRow(item) {
  const raw = typeof item.raw_data === 'string' ? JSON.parse(item.raw_data) : item.raw_data;
  assert.ok(raw && Array.isArray(raw.headers) && Array.isArray(raw.values), '缺少原始字段数据');
  assert.deepEqual(raw.headers, COLUMNS.map(c => c.label), '原始数据必须完整包含全部42个字段，且顺序一致');
  assert.equal(raw.values.length, COLUMNS.length, '原始字段数量不完整');
  return raw.values;
}

function rowKey(item, organization) {
  assert.ok(typeof organization === 'string' && organization.trim(), '缺少组织编码');
  assert.ok(item.order_no && item.line_no, '缺少订单号或行号');
  return JSON.stringify([organization, String(item.order_no), String(item.line_no)]);
}

function indexRows(items, organization, window) {
  const index = new Map();
  for (const item of items) {
    const key = rowKey(item, organization);
    assert.ok(!index.has(key), `重复订单明细：${key}`);
    const values = rawRow(item);
    assert.equal(String(values[7]), String(item.order_no), '原始订单号与明细不一致');
    assert.equal(String(values[10]), String(item.line_no), '原始行号与明细不一致');
    for (let i = 0; i < COLUMNS.length; i++) if (COLUMNS[i].numeric) decimal(values[i]);
    if (window) {
      assert.equal(values[2], '已核准', '同步数据包含非已核准订单');
      const date = String(item.biz_date || '').slice(0, 10);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= window.start && date <= window.end,
        '同步数据包含日期范围外的订单');
    }
    index.set(key, { item, values });
  }
  return index;
}

function summarize(index) {
  const rows = [...index.values()];
  const sumColumn = key => decimalSum(rows.map(row => row.values[COLUMNS.findIndex(c => c.key === key)]));
  return { orders: new Set(rows.map(row => String(row.item.order_no))).size, lines: rows.length,
    quantity: sumColumn('quantity'), amount: sumColumn('tax_amount') };
}

// Business changes are reported separately from source-to-database errors.
function compareSnapshots(previousItems, incomingItems, { organization, window } = {}) {
  const previous = indexRows(previousItems, organization);
  const incoming = indexRows(incomingItems, organization, window);
  const added = [], removed = [], changed = [];
  for (const [key, next] of incoming) {
    const old = previous.get(key);
    if (!old) { added.push(key); continue; }
    const fields = [];
    for (let i = 0; i < COLUMNS.length; i++) {
      const a = old.values[i], b = next.values[i];
      const equal = COLUMNS[i].numeric ? decimal(a) === decimal(b) : a === b;
      if (!equal) fields.push({ field: COLUMNS[i].label, before: a, after: b });
    }
    if (fields.length) changed.push({ key, fields });
  }
  for (const [key, old] of previous) if (!incoming.has(key)) {
    const rawDate = old.values[COLUMNS.findIndex(c => c.key === 'biz_date')];
    const date = typeof rawDate === 'string' ? rawDate.slice(0, 10) : null;
    removed.push({ key, reason: window && date && date < window.start
      ? 'outside-date-window' : 'requires-source-confirmation' });
  }
  return { previous: summarize(previous), incoming: summarize(incoming), added, removed, changed };
}

function normalized(value, field) {
  if (value === null || value === undefined) return null;
  if (COLUMNS.some(c => c.key === field && c.numeric) || ['item_count', 'total_amount',
    'untaxed_amount', 'purchase_amount', 'refund_amount'].includes(field)) return decimal(value);
  if (['biz_date', 'created_time'].includes(field)) {
    if (value instanceof Date) {
      const pad = n => String(n).padStart(2, '0');
      const day = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
      return field === 'biz_date' ? day : `${day} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
    }
    return String(value).replace('T', ' ').slice(0, field === 'biz_date' ? 10 : 19);
  }
  return String(value);
}

function reconcileStoredData(orders, savedOrders, savedItems, { organization, window } = {}) {
  const expectedItems = orders.flatMap(order => order.items);
  const source = indexRows(expectedItems, organization, window);
  const actual = indexRows(savedItems, organization);
  assert.equal(actual.size, source.size, '入库明细数与源数据不一致');
  const byOrder = new Map();
  for (const order of savedOrders) {
    assert.ok(!byOrder.has(String(order.order_no)), '数据库存在重复订单');
    byOrder.set(String(order.order_no), order);
  }
  assert.equal(byOrder.size, orders.length, '入库订单数与源数据不一致');
  for (const order of orders) {
    const stored = byOrder.get(String(order.order_no));
    assert.ok(stored, `缺少订单：${order.order_no}`);
    for (const field of ORDER_FIELDS) assert.equal(normalized(stored[field], field), normalized(order[field], field),
      `订单字段不一致：${order.order_no} / ${field}`);
    assert.equal(Number(stored.line_count), order.items.length, '订单明细行数不一致');
  }
  let checkedCells = 0;
  for (const [key, expected] of source) {
    const stored = actual.get(key);
    assert.ok(stored, `缺少明细：${key}`);
    assert.deepEqual(stored.values, expected.values, `42个原始字段不一致：${key}`);
    const parent = byOrder.get(String(expected.item.order_no));
    assert.equal(String(stored.item.order_id), String(parent.id), '明细关联到错误的订单');
    for (const field of ITEM_FIELDS) {
      if (field === 'raw_data') continue;
      assert.equal(normalized(stored.item[field], field), normalized(expected.item[field], field),
        `明细字段不一致：${key} / ${field}`);
    }
    checkedCells += COLUMNS.length;
  }
  assert.deepEqual(summarize(actual), summarize(source), '入库汇总与源数据不一致');
  return { passed: true, duplicateOrders: 0, duplicateLines: 0, missingLines: 0,
    unexpectedLines: 0, mismatchedFields: 0, checkedCells, ...summarize(source) };
}

module.exports = { compareSnapshots, reconcileStoredData };
