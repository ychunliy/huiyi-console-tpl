const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SHOPS, normalizeShop, writeLocal } = require('../services/jushuitan-local-orders.service.cjs');
const shop = SHOPS[1];
const range = { start: '2026-09-25', end: '2026-12-23', syncDate: '2026-12-24' };
const payment = { pay_id: 5, is_order_pay: true, amount: '12.31' };
const row = (id, extra) => ({
  shop_id: shop.shopId, o_id: id, so_id: String(id), order_date: '2026-12-23 11:00:00', status: 'Sent',
  pay_amount: '13.00', pays: [payment], items: [{ qty: 2, name: '商品' }], receiver_address: '不要复制', ...extra,
});

test('imports order data without guessing currency or exposing recipient data', () => {
  const [out] = normalizeShop([row(1)], shop, range);
  assert.equal(out.platform, 'douyin');
  assert.equal(out.item_count, 2);
  assert.equal(out.is_counted, 0);
  assert.equal(out.total_amount, null);
  assert.equal(out.paid_amount, null);
  assert.doesNotMatch(out.raw_data, /不要复制/);
});

test('takes order payable and actual payments separately and omits payments shared by multiple orders', () => {
  const [valid] = normalizeShop([row(1, { currency: 'CNY', pays: [payment, { ...payment }] })], shop, range);
  assert.equal(valid.paid_amount, '12.31');
  assert.equal(valid.total_amount, '13.00');
  const ambiguous = normalizeShop([row(1, { currency: 'CNY' }), row(2, { currency: 'CNY' })], shop, range);
  assert.ok(ambiguous.every(r => r.paid_amount === null));
  assert.throws(() => normalizeShop([row(1), row(1)], shop, range), /订单号/);
});

test('never writes to a non-test database', async () => {
  const batches = new Map(SHOPS.map(s => [s.platform, []]));
  const db = { query: async () => [[{ name: 'production' }]], beginTransaction: () => assert.fail() };
  await assert.rejects(writeLocal(db, batches, range), /仅允许写入本机/);
});
