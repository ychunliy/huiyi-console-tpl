const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decimalSum } = require('../services/b2b-excel.service');
const { accountingCurrencies, attachAccountingCurrencies, planCurrencyBackfill } =
  require('../services/u9-accounting-currency.service');

test('核算币种与交易币种不同也以核算币种为准', () => {
  const rows = [
    { DocNo: 'one', TC: { Code: 'C009', Name: '美元' }, AC: { Code: 'C003', Name: '港元' } },
    { DocNo: 'two', AC: { Code: 'C001', Name: '人民币元' } },
    { DocNo: 'three', AC: { Code: 'C009', Name: '美元' } },
  ];
  const byOrder = accountingCurrencies(rows);
  assert.deepEqual(byOrder, { one: 'HKD', two: 'CNY', three: 'USD' });
  const orders = rows.map(row => ({ order_no: row.DocNo, total_amount: '20.1' }));
  attachAccountingCurrencies(orders, byOrder);
  assert.deepEqual(orders.map(o => o.currency), ['HKD', 'CNY', 'USD']);
  assert.ok(orders.every(o => o.total_amount === '20.1'));
  assert.throws(() => accountingCurrencies([{ DocNo: 'one', TC: rows[0].TC }]), /核算币种/);
  assert.throws(() => accountingCurrencies([{ DocNo: 'one', AC: { Code: 'C003', Name: '美元' } }]), /核算币种/);
  assert.throws(() => accountingCurrencies([rows[0], rows[0]]), /重复/);
  assert.throws(() => attachAccountingCurrencies(orders, { one: 'HKD', two: 'CNY', other: 'USD' }), /缺失/);
});

test('回填核对业务日期及每行核算金额，保留未匹配与已有一致数据', () => {
  const orders = [{ order_no: 'one', biz_date: '2026-12-22', total_amount: '20.1', currency: 'HKD',
    items: [{ line_no: '10', tax_amount: 10 }, { line_no: '20', tax_amount: 10.1 }] }];
  const saved = { id: 41, order_no: 'one', biz_date: '2026-12-22', total_amount: '20.1000', currency: null };
  const items = [{ order_id: 41, order_no: 'one', line_no: 10, tax_amount: '10.0000' },
    { order_id: 41, order_no: 'one', line_no: 20, tax_amount: '10.1000' }];
  const check = (row, lines = items) => planCurrencyBackfill(orders, [row], lines, decimalSum);
  assert.deepEqual(check(saved), { updates: [{ id: 41, orderNumber: 'one', before: null, currency: 'HKD' }],
    unmatched: [], byCurrency: { HKD: 1 } });
  assert.deepEqual(check({ ...saved, currency: 'HKD' }).updates, []);
  assert.throws(() => check({ ...saved, currency: 'USD' }), /冲突/);
  assert.deepEqual(check({ ...saved, biz_date: '2026-12-21' }).unmatched, ['one']);
  assert.deepEqual(check(saved, [items[0], items[0]]).unmatched, ['one']);
  assert.deepEqual(check(saved, [{ ...items[0], tax_amount: 11 }, { ...items[1], tax_amount: 9.1 }]).unmatched, ['one']);
});
