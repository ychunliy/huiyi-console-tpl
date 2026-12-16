const { test } = require('node:test');
const assert = require('node:assert/strict');
const { COLUMNS } = require('../services/b2b-excel.service');
const { compareSnapshots, reconcileStoredData } = require('../services/b2b-reconciliation.service');
const options = { organization: '110', window: { start: '2026-09-18', end: '2026-12-16' } };

function fixture() {
  const values = COLUMNS.map(() => null);
  Object.assign(values, { 2: '已核准', 7: 'SO-1', 9: '2026-12-16', 10: '10', 18: 2, 25: 10.005 });
  const item = { order_no: 'SO-1', line_no: '10', biz_date: '2026-12-16', quantity: 2,
    tax_amount: 10.005, raw_data: JSON.stringify({ headers: COLUMNS.map(c => c.label), values }) };
  const order = { order_no: 'SO-1', line_count: 1, item_count: '2', total_amount: '10.005', items: [item] };
  return { orders: [order], savedOrders: [{ ...order, id: 123, total_amount: '10.00500000000000' }],
    savedItems: [{ ...item, order_id: 123, quantity: '2.00000000000000', tax_amount: '10.00500000000000' }] };
}
function run(f) { return reconcileStoredData(f.orders, f.savedOrders, f.savedItems, options); }
function changeRaw(item, index, value) {
  const raw = JSON.parse(item.raw_data); raw.values[index] = value; item.raw_data = JSON.stringify(raw);
}

test('完整42字段、父子关联及精确金额匹配通过', () => {
  const report = run(fixture());
  assert.equal(report.checkedCells, 42);
  assert.equal(report.amount, '10.005');
  assert.equal(report.passed, true);
});
test('重复行、重复订单、少行、多行、错单都阻止提交', () => {
  for (const corrupt of [
    f => f.savedItems.push({ ...f.savedItems[0] }),
    f => f.savedOrders.push({ ...f.savedOrders[0] }),
    f => f.savedItems.splice(0),
    f => { f.savedItems[0].order_id = 999; },
    f => { f.savedItems[0].order_no = 'SO-2'; changeRaw(f.savedItems[0], 7, 'SO-2'); },
    f => { f.savedItems[0].line_no = '20'; changeRaw(f.savedItems[0], 10, '20'); },
  ]) { const f = fixture(); corrupt(f); assert.throws(() => run(f)); }
});
test('汇总相同仍逐字段发现篡改、空值差异和字段缺失', () => {
  for (const corrupt of [
    f => changeRaw(f.savedItems[0], 27, '备注丢失'),
    f => changeRaw(f.savedItems[0], 1, ''),
    f => { const r = JSON.parse(f.savedItems[0].raw_data); r.values.pop(); f.savedItems[0].raw_data = JSON.stringify(r); },
    f => { f.savedItems[0].quantity = '2.00000000000001'; },
    f => { f.savedOrders[0].total_amount = '10'; },
  ]) { const f = fixture(); corrupt(f); assert.throws(() => run(f)); }
});
test('非核准、超出90天和源数据重复都拒绝', () => {
  for (const corrupt of [
    f => changeRaw(f.orders[0].items[0], 2, '开立'),
    f => { f.orders[0].items[0].biz_date = '2026-09-17'; },
    f => f.orders[0].items.push({ ...f.orders[0].items[0] }),
  ]) { const f = fixture(); corrupt(f); assert.throws(() => run(f)); }
});
test('业务新增、删除、字段变化与同步错误分开列示', () => {
  const f = fixture(), before = structuredClone(f.orders[0].items), incoming = structuredClone(before);
  changeRaw(incoming[0], 27, '新备注');
  const changes = compareSnapshots(before, incoming, options);
  assert.equal(changes.changed.length, 1);
  assert.equal(changes.changed[0].fields[0].field, '备注');
  assert.equal(compareSnapshots([], incoming, options).added.length, 1);
  const removed = compareSnapshots(before, [], options);
  assert.equal(removed.removed[0].reason, 'requires-source-confirmation');
  changeRaw(before[0], 9, '2026-09-17');
  assert.equal(compareSnapshots(before, [], options).removed[0].reason, 'outside-date-window');
});
