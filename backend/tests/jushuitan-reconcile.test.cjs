const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compareOrders } = require('../services/jushuitan-reconcile.service.cjs');

const base = { order_no: '101', online_order_no: '1001', order_time: '2026-12-23 09:00:00',
  order_status: 'Sent', currency: null, total_amount: null, paid_amount: null };

test('compares by internal id without treating blanks as successful monetary reconciliation', () => {
  const api = [base, { ...base, order_no: '102' }, { ...base, order_no: '103' }];
  const local = [base, { ...base, order_no: '102', online_order_no: '1002', order_status: 'Finished', paid_amount: '0.00' },
    { ...base, order_no: '104' }];
  assert.deepEqual(compareOrders(api, local), {
    apiRows: 3, localRows: 3, apiOnly: 1, localOnly: 1, identityMismatch: 1,
    statusMismatch: 1, amountMismatch: 1, amountMatched: 0, amountUnverified: 1,
  });
  assert.throws(() => compareOrders([base, base], [base]), /重复/);
});
