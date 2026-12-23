const assert = require('node:assert/strict');

// U9 uses its own currency codes. Only map verified code/name pairs.
const currencies = {
  C001: ['人民币元', 'CNY'],
  C003: ['港元', 'HKD'],
  C009: ['美元', 'USD'],
};
const codes = new Set(Object.values(currencies).map(([, code]) => code));

function accountingCurrencies(orders) {
  const byOrder = new Map();
  for (const order of orders) {
    const code = order.AC?.Code;
    const mapped = Object.hasOwn(currencies, code) ? currencies[code] : undefined;
    assert.ok(mapped && mapped[0] === order.AC.Name, 'U9 订单缺少已验证的核算币种');
    assert.ok(order.DocNo && !byOrder.has(order.DocNo), '核算币种对应的订单号缺失或重复');
    byOrder.set(order.DocNo, mapped[1]);
  }
  return Object.fromEntries(byOrder);
}

function attachAccountingCurrencies(orders, byOrder) {
  assert.ok(byOrder && typeof byOrder === 'object' && !Array.isArray(byOrder), '同步包缺少核算币种');
  assert.equal(Object.keys(byOrder).length, orders.length, '核算币种清单与订单数不一致');
  for (const order of orders) {
    assert.ok(Object.hasOwn(byOrder, order.order_no) && codes.has(byOrder[order.order_no]), '订单核算币种无效或缺失');
    order.currency = byOrder[order.order_no];
  }
}

// Backfill only when the saved order and each of its amount-bearing lines
// match the source. Do not replace orders or pair a new currency with old amounts.
function planCurrencyBackfill(orders, savedOrders, savedItems, decimalSum) {
  const source = new Map(orders.map(o => [String(o.order_no), o]));
  const savedLines = new Map();
  for (const item of savedItems) {
    if (!savedLines.has(String(item.order_id))) savedLines.set(String(item.order_id), []);
    savedLines.get(String(item.order_id)).push(item);
  }
  const amount = value => value == null || value === '' ? null : decimalSum([value]);
  const updates = [], unmatched = [], byCurrency = {};
  for (const saved of savedOrders) {
    const order = source.get(String(saved.order_no));
    const lines = savedLines.get(String(saved.id)) || [];
    const incoming = new Map(order?.items.map(l => [String(l.line_no), amount(l.tax_amount)]));
    if (!order || String(saved.biz_date).slice(0, 10) !== order.biz_date ||
        new Set(lines.map(l => String(l.line_no))).size !== lines.length ||
        lines.length !== incoming.size || amount(saved.total_amount) !== amount(order.total_amount) ||
        !lines.every(l => String(l.order_no) === String(saved.order_no) &&
          incoming.has(String(l.line_no)) && incoming.get(String(l.line_no)) === amount(l.tax_amount))) {
      unmatched.push(saved.order_no);
      continue;
    }
    const currency = order.currency;
    assert.ok(codes.has(currency), '无法回填未经验证的核算币种');
    byCurrency[currency] = (byCurrency[currency] || 0) + 1;
    if (saved.currency === currency) continue;
    assert.ok(saved.currency == null || saved.currency === '', '已有币种与 U9 核算币种冲突');
    updates.push({ id: saved.id, orderNumber: saved.order_no, before: saved.currency, currency });
  }
  return { updates, unmatched, byCurrency };
}

module.exports = { accountingCurrencies, attachAccountingCurrencies, planCurrencyBackfill };
