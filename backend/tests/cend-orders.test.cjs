const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PAID_SQL } = require('../services/cend-order-status.service');

const source = fs.readFileSync(path.join(__dirname, '../controllers/orders.controller.js'), 'utf8');
function setup(responses) {
  const calls = [];
  const db = {
    async query(sql, params) {
      calls.push({ sql, params: Array.from(params) });
      assert.ok(responses.length, 'unexpected database query');
      return responses.shift();
    }
  };
  const exports = {};
  vm.runInNewContext(source, { exports, console, require: name => {
    if (name === '../services/cend-order-status.service') return require(name);
    assert.equal(name, '../config/db');
    return db;
  } });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  return { calls, res, ...exports };
}

test('C 端订单列表和分页总数默认均为已发货', async () => {
  const row = { id: 9, status_code: 'shipped', platform: 'jd' };
  const { calls, res, getOrders } = setup([[[{ total: 8 }]], [[row]]]);
  await getOrders({ query: { platform: 'jd', page: '2', pageSize: '5', isCounted: '1' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.total, 8);
  assert.deepEqual(res.body.data.list, [row]);
  const where = "WHERE status_code = 'shipped' AND platform = ? AND is_counted = ?";
  assert.ok(calls[0].sql.endsWith(where));
  assert.ok(calls[1].sql.includes(where + ' ORDER BY'));
  assert.deepEqual(calls.map(call => call.params), [['jd', 1], ['jd', 1, 5, 5]]);
});

test('C 端列表传入其他状态也不能放宽已发货限制', async () => {
  const { calls, res, getOrders } = setup([[[{ total: 0 }]], [[]]]);
  await getOrders({ query: { statusCode: 'completed' } }, res);
  assert.ok(calls.every(call => call.sql.includes("WHERE status_code = 'shipped' AND status_code = ?")));
  assert.equal(res.body.data.total, 0);
});

test('详情仅允许已发货和指定的已付款订单，不开放其他状态', async () => {
  const { calls, res, getOrderById } = setup([[[]]]);
  await getOrderById({ params: { id: '10' } }, res);
  assert.deepEqual(calls, [{ sql: `SELECT * FROM orders WHERE id = ? AND (status_code = 'shipped' OR ${PAID_SQL})`, params: ['10'] }]);
  assert.equal(res.statusCode, 404);
});

test('已付款的列表和分页共用来源和状态条件，不展示亚马逊旧记录的伪实付', async () => {
  const { calls, res, getOrders } = setup([[[{ total: 1 }]], [[
    { id: 9, platform: 'amazon', status_code: 'paid', paid_amount: '10.00', total_amount: '10.00' }
  ]]]);
  await getOrders({ query: { platform: 'amazon', statusCode: 'paid' } }, res);
  const where = `WHERE ${PAID_SQL} AND platform = ?`;
  assert.ok(calls[0].sql.endsWith(where));
  assert.ok(calls[1].sql.includes(where + ' ORDER BY'));
  assert.equal(res.body.data.total, 1);
  assert.equal(res.body.data.list[0].total_amount, '10.00');
  assert.equal(res.body.data.list[0].paid_amount, null);
});
