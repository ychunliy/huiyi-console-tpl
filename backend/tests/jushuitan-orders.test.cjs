const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { listOrdersForDay, listOrdersForWindow, last90Windows, probeRefundsForDay } = require('../services/jushuitan-client.service.cjs');
const { summarizeOrders, readOrderWindows } = require('../scripts/check-jushuitan-orders.cjs');

const day = '2026-12-23';
const shopId = 18861567;
const config = { appKey: 'fake-key', appSecret: 'fake-secret', accessToken: 'fake-token' };
const now = () => Date.parse('2026-12-23T17:00:00Z'); // Beijing is already Dec 24.
const order = (o_id, extra) => ({ o_id, order_date: day + ' 12:00:00', shop_id: shopId, ...extra });
const page = (page_index, orders, data_count, has_next = false) => (
  Response.json({ code: 0, data: { page_index, orders, data_count, has_next } })
);
const list = (...responses) => listOrdersForDay(config, shopId, day, {
  now, delay: async () => {}, fetchImpl: async () => responses.shift(),
});

test('lets a reconciliation probe stop at the export time without allowing future timestamps', async () => {
  const today = '2026-12-24';
  const asOf = '00:45:00';
  await probeRefundsForDay(config, shopId, today, {
    now, asOf, fetchImpl: async (_url, { body }) => {
      const biz = JSON.parse(body.get('biz'));
      assert.equal(biz.modified_begin, today + ' 00:00:00');
      assert.equal(biz.modified_end, today + ' ' + asOf);
      return Response.json({ code: 0, data: { has_next: false, datas: [], data_count: 0 } });
    },
  });
  const fetchImpl = () => assert.fail('must not send');
  for (const [start, end, cutoff] of [
    [today, today, '01:00:01'],
    [today, today, '00:60:00'],
    [day, day, asOf],
    [day, today, asOf],
  ]) {
    assert.throws(() => probeRefundsForDay(config, shopId, start, {
      now, end, asOf: cutoff, fetchImpl,
    }), /结束时间无效/);
  }
});

test('reads a read-only refund page scoped to one shop and rejects invalid dates or paging', async () => {
  const result = await probeRefundsForDay(config, shopId, '2026-12-17', {
    end: day, page: 2, pageSize: 50, now, fetchImpl: async (url, { body, redirect }) => {
      assert.equal(url, 'https://openapi.jushuitan.com/open/refund/single/query');
      assert.equal(redirect, 'error');
      assert.deepEqual(JSON.parse(body.get('biz')), {
        shop_id: shopId, modified_begin: '2026-12-17 00:00:00', modified_end: day + ' 23:59:59',
        page_index: 2, page_size: 50, is_get_total: true,
      });
      return Response.json({ code: 0, data: { page_index: 2, datas: [{ as_id: 123 }] } });
    },
  });
  assert.equal(result.page_index, 2);
  const fetchImpl = () => assert.fail('must not call the interface');
  assert.throws(() => probeRefundsForDay(config, shopId, '2026-12-16', { now, end: day, fetchImpl }), /七天/);
  assert.throws(() => probeRefundsForDay(config, shopId, day, { now, page: 0, fetchImpl }), /分页/);
});

test('sends a signed, single-shop order query for the Beijing calendar day and checks both pages', async () => {
  let calls = 0;
  const rows = [order('9007199254740993'), order(2)];
  const result = await listOrdersForDay(config, shopId, day, {
    now, delay: async () => {},
    fetchImpl: async (url, { body, method, redirect }) => {
      assert.equal(url, 'https://openapi.jushuitan.com/open/orders/single/query');
      assert.equal(method, 'POST');
      assert.equal(redirect, 'error');
      assert.equal(body.has('app_secret'), false);
      assert.equal(body.get('version'), '2');
      assert.deepEqual(JSON.parse(body.get('biz')), {
        page_index: ++calls, page_size: 50, shop_id: shopId, date_type: 2, is_get_total: true,
        modified_begin: day + ' 00:00:00', modified_end: day + ' 23:59:59',
      });
      const raw = `fake-secretaccess_tokenfake-tokenapp_keyfake-keybiz${body.get('biz')}charsetUTF-8timestamp${now() / 1000}version2`;
      assert.equal(body.get('sign'), createHash('md5').update(raw).digest('hex'));
      return page(calls, [rows[calls - 1]], 2, calls === 1);
    },
  });
  assert.deepEqual(result, rows);
  assert.equal(calls, 2);
});

test('rejects out-of-scope orders, incomplete pages and duplicate order IDs', async () => {
  await assert.rejects(list(page(1, [order(1, { shop_id: 99 })], 1)), /不在指定/);
  await assert.rejects(list(page(1, [order(1, { order_date: '2026-12-24 00:00:00' })], 1)), /不在指定/);
  await assert.rejects(list(page(1, [order(1)], 2)), /分页/);
  await assert.rejects(list(page(1, [order(1)], 2, true), page(2, [order('1')], 2)), /重复/);
  assert.deepEqual(await list(page(1, null, 0)), []);
});

test('does not send a request for the current unfinished day or an invalid date', async () => {
  const fetchImpl = () => assert.fail('must not send a request');
  for (const invalid of ['', '2026-12-24', '2026-11-31', '2026-09-24']) {
    await assert.rejects(listOrdersForDay(config, shopId, invalid, { now, fetchImpl }), /已结束/);
  }
});

test('summarizes only supported payment rows without inventing currencies or using payable amounts', () => {
  const pay = (pay_id, amount, extra) => ({ pay_id, amount, is_order_pay: true, ...extra });
  const result = summarizeOrders([
    order(1, { so_id: 'A', currency: 'CNY', pays: [pay(1, '0.10'), pay(2, '0.20'), pay(9, 100, { status: 'Cancelled' })] }),
    order(2, { so_id: 'A', is_split: true, currency: 'CNY', pays: [pay('1', '0.1'), pay(3, '0.00')] }),
    order(3, { so_id: 'B', pay_amount: 99, pays: [pay(4, 99)] }),
    order(4, { so_id: 'C', currency: 'USD', pays: [pay(5, '3.22'), pay(6, 10)] }),
    order(5, { currency: 'USD', pays: [pay(6, 11)] }),
    order(6, { currency: 'CNY', pays: [pay(7, null), pay(8, 10, { pay_type: -1 })] }),
  ]);
  assert.deepEqual(result, {
    rows: 6, onlineReferences: 3, splitOrMerged: 1, incomplete: 2, duplicate: 1, excludedPaymentIds: 3,
    diagnostics: { noPayments: 0, noEligiblePayment: 0, missingCurrency: 1, currencyConflict: 0, badAmount: 1, badId: 0, unknownPayFlag: 0 },
    money: [{ currency: 'CNY', amount: '0.30', count: 3 }, { currency: 'USD', amount: '3.22', count: 1 }],
  });
});

test('keeps absent amounts distinct from an explicit zero payment', () => {
  const row = (pay) => order(1, { currency: 'CNY', pay_amount: 100, pays: [{ pay_id: 1, is_order_pay: true, amount: pay }] });
  assert.deepEqual(summarizeOrders([row(null)]).money, []);
  assert.deepEqual(summarizeOrders([row(0)]).money, [{ currency: 'CNY', amount: '0.00', count: 1 }]);
});

test('plans all 90 finished Beijing dates once, with no gaps or overlapping windows', () => {
  const ms = (date) => Date.parse(date + 'T00:00:00Z');
  const windows = last90Windows(now());
  assert.equal(windows.length, 13);
  assert.equal(windows[0].start, '2026-09-25');
  assert.equal(windows.at(-1).end, day);
  let next = ms(windows[0].start);
  for (const { start, end } of windows) {
    assert.equal(ms(start), next);
    assert.ok(ms(end) - ms(start) <= 6 * 86_400_000);
    next = ms(end) + 86_400_000;
  }
  assert.equal(next - ms(windows[0].start), 90 * 86_400_000);
});

test('queries valid seven-day range end to end; refuses an eighth day and out-of-range rows', async () => {
  const start = '2026-12-17';
  const results = await listOrdersForWindow(config, shopId, start, day, {
    now, fetchImpl: async (_url, { body }) => {
      const biz = JSON.parse(body.get('biz'));
      assert.equal(biz.modified_begin, start + ' 00:00:00');
      assert.equal(biz.modified_end, day + ' 23:59:59');
      return page(1, [order(1, { order_date: start + ' 00:00:00' }), order(2)], 2);
    },
  });
  assert.equal(results.length, 2);
  await assert.rejects(listOrdersForWindow(config, shopId, '2026-12-16', day, {
    now, fetchImpl: () => assert.fail('must not send'),
  }), /1 至 7/);
  await assert.rejects(listOrdersForWindow(config, shopId, start, day, {
    now, fetchImpl: async () => page(1, [order(1, { order_date: '2026-12-16 23:59:59' })], 1),
  }), /不在指定/);
});

test('does not report a partial period or a zero on window failure; checks cross-window duplicates', async () => {
  const windows = last90Windows(now()).slice(0, 2);
  const seen = [];
  const options = {
    anchorNow: now(), progress: (done) => seen.push(done), delay: async () => {},
    query: async () => [order(1, { receiver_address: 'private' })],
  };
  await assert.rejects(readOrderWindows(config, shopId, windows, options), /第 2\/2 段.*跨段重复.*不输出/);
  assert.deepEqual(seen, [1]);
  let calls = 0;
  options.query = async () => {
    if (++calls === 1) return [];
    throw new Error('接口调用失败');
  };
  await assert.rejects(readOrderWindows(config, shopId, windows, options), /第 2\/2 段.*调用失败.*不输出/);
  options.query = async () => [];
  assert.deepEqual(await readOrderWindows(config, shopId, windows, options), []);
});
