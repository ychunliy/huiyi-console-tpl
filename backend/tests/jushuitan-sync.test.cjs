const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listOrdersForWindow, rolling90Windows } = require('../services/jushuitan-client.service.cjs');
const { SHOPS, SOURCE, normalizeShop, writeSnapshot } = require('../services/jushuitan-local-orders.service.cjs');

const range = { start: '2026-09-28', end: '2026-12-26', syncDate: '2026-12-26' };
const anchorNow = Date.parse('2026-12-26T00:30:00Z');
const order = (shop, id, status, date = '2026-12-26 08:15:00') => ({
  shop_id: shop.shopId, o_id: id, status, order_date: date, currency: 'CNY', pay_amount: '12.00',
  pays: [{ pay_id: id, is_order_pay: true, amount: '12.00' }],
});

test('the 90-day window includes orders placed this morning but not after the run starts', async () => {
  const windows = rolling90Windows(anchorNow);
  assert.equal(windows.length, 13);
  assert.equal(windows[0].start, range.start);
  assert.equal(windows.at(-1).end, range.end);
  const query = async (row) => listOrdersForWindow({ appKey: 'fake', appSecret: 'fake', accessToken: 'fake' },
    SHOPS[0].shopId, range.end, range.end, { anchorNow, includeToday: true, fetchImpl: async (_url, request) => {
      assert.equal(JSON.parse(request.body.get('biz')).modified_end, '2026-12-26 08:30:00');
      return { ok: true, json: async () => ({ code: 0,
        data: { orders: [row], page_index: 1, data_count: 1, has_next: false } }) };
    } });
  assert.equal((await query(order(SHOPS[0], 1, 'WaitConfirm'))).length, 1);
  await assert.rejects(query(order(SHOPS[0], 1, 'WaitConfirm', '2026-12-26 08:31:00')), /日期内/);
});

test('retries a temporary error without skipping a page; persistent errors still abort', async () => {
  const delays = [];
  let attempts = 0;
  const preflight = (recover) => listOrdersForWindow({ appKey: 'fake', appSecret: 'fake', accessToken: 'fake' },
    SHOPS[0].shopId, range.end, range.end, {
      anchorNow, includeToday: true, retryCode200: true, delay: async ms => delays.push(ms),
      fetchImpl: async (_url, request) => {
        assert.equal(JSON.parse(request.body.get('biz')).page_index, 1);
        attempts++;
        return { ok: true, json: async () => recover && attempts === 2
          ? { code: 0, data: { orders: [order(SHOPS[0], 1, 'Sent')], page_index: 1, data_count: 1, has_next: false } }
          : { code: 200 } };
      },
    });
  assert.equal((await preflight(true)).length, 1);
  assert.deepEqual(delays, [3000]);
  delays.length = 0;
  await assert.rejects(preflight(false), /错误码 200/);
  assert.deepEqual(delays, [3000, 9000, 24000]);
});

function fixture() {
  const batches = new Map(SHOPS.map(shop => [shop.platform, normalizeShop([
    order(shop, 1, 'WaitConfirm'), order(shop, 2, 'Sent'), order(shop, 3, 'Cancelled'),
  ], shop, range)]));
  const existing = (shop, id, order_time = '2026-12-26 08:15:00', source = SOURCE) =>
    ({ id, order_no: String(id), order_time, source, shopId: String(shop.shopId) });
  const old = new Map(SHOPS.map(shop => [shop.platform, [
    existing(shop, 1), existing(shop, 3), existing(shop, 4, '2026-09-27 12:00:00'), existing(shop, 5, undefined, 'other'),
  ]]));
  const changes = [];
  const saved = new Map(SHOPS.map(shop => [shop.platform, []]));
  const db = {
    beginTransaction: async () => changes.push('begin'),
    commit: async () => changes.push('commit'),
    rollback: async () => changes.push('rollback'),
    query: async (sql, args) => {
      if (sql.includes('DATABASE() AS name')) return [[{ name: 'huiyi_test' }]];
      if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('FOR UPDATE')) return [old.get(args[0])];
      if (sql.startsWith('DELETE')) {
        assert.deepEqual(args.slice(2), [SOURCE, String(SHOPS.find(s => s.platform === args[1]).shopId)]);
        changes.push('delete:' + args[0]); return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE')) {
        assert.equal(args[1], 1);
        changes.push('update'); saved.get(args[2]).push(args[0]); return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT')) {
        const [keys, [row]] = args;
        const next = Object.fromEntries(keys.map((key, i) => [key, row[i]]));
        changes.push('insert'); saved.get(next.platform).push(next); return [{ affectedRows: 1 }];
      }
      if (sql.includes('SELECT order_no')) return [saved.get(args[0])];
      if (sql.includes('RELEASE_LOCK')) return [];
      assert.fail(sql);
    },
  };
  return { db, batches, old, changes };
}

test('preview checks conflicts and scope without writing; apply replaces only the two allowed states', async () => {
  const { db, batches, changes } = fixture();
  const result = await writeSnapshot(db, batches, range, { target: 'local' });
  assert.deepEqual(changes, ['begin', 'rollback']);
  assert.ok(result.every(r => r.rows === 2 && r.shipped === 1 && r.paidWaitingAudit === 1 &&
    r.expired === 1 && r.excluded === 1 && r.verifiedPaymentCents.CNY === '2400'));
  const actual = await writeSnapshot(db, batches, range, { target: 'local', apply: true });
  assert.deepEqual(actual, result);
  assert.deepEqual(changes.slice(2), ['begin', ...Array(2).fill(['delete:3', 'delete:4', 'update', 'insert']).flat(), 'commit']);
});

test('an unexplained missing order in the second shop rolls back both shops', async () => {
  const { db, batches, old, changes } = fixture();
  old.get('douyin')[2].order_time = '2026-10-01 12:00:00';
  await assert.rejects(writeSnapshot(db, batches, range, { target: 'local', apply: true }), /接口未返回已有订单/);
  assert.equal(changes.at(-1), 'rollback');
  assert.ok(!changes.includes('commit'));
});
