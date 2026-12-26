const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createConverter, createRateReader } = require('../services/exchange-rates.service');

const hour = 3_600_000;
const time = Date.parse('2026-12-24T06:00:00Z');
const quote = (quote = 'CNY', rate = 7, date = '2026-12-24', base = 'USD') => ({ quote, rate, date, base });
const ok = (payload = [quote(), quote('EUR', 0.8, '2026-12-23')]) => ({ ok: true, json: async () => payload });

test('汇率请求共享缓存，并发合并，每小时按需刷新', async () => {
  let clock = Date.parse('2026-12-24T23:00:00Z'), resolve, calls = 0;
  const read = createRateReader({
    now: () => clock,
    fetchRates: (url, options) => {
      calls++;
      assert.equal(url, 'https://api.frankfurter.dev/v2/rates?base=USD');
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      return new Promise(done => { resolve = done; });
    }
  });
  const a = read(), b = read();
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve(ok());
  const [first, second] = await Promise.all([a, b]);
  assert.deepEqual(first, second);
  assert.equal(first.status, 'fresh');
  assert.deepEqual(first.dates, { CNY: '2026-12-24', EUR: '2026-12-23' });
  assert.deepEqual(first.rates, { USD: 1, CNY: 7, EUR: 0.8 });
  clock += hour - 1;
  await read();
  assert.equal(calls, 1);
  clock++;
  const later = read();
  await Promise.resolve();
  assert.equal(calls, 2);
  resolve(ok([quote('CNY', 7.1, '2026-12-25')]));
  assert.equal((await later).dates.CNY, '2026-12-25');
});

test('刷新失败或收到倒退报价时使用已有报价，超时限就不再换算', async () => {
  let clock = time, calls = 0, response = ok();
  const read = createRateReader({
    now: () => clock, fetchRates: async () => { calls++; return response; }
  });
  assert.equal((await read()).status, 'fresh');
  clock += hour;
  response = ok([quote('CNY', 6.9, '2026-12-23')]);
  assert.equal((await read()).status, 'stale');
  response = { ok: false };
  assert.equal((await read()).rates.CNY, 7);
  assert.equal(calls, 2);
  clock += 5 * 60_000;
  assert.equal((await read()).status, 'stale');
  assert.equal(calls, 3);
  clock = time + 3 * 24 * hour;
  assert.equal((await read()).status, 'stale');
  clock = time + 7 * 24 * hour;
  assert.deepEqual(await read(), { source: 'Frankfurter', status: 'unavailable' });
});

test('拒绝错误基准币种、无效日期、未来或过期报价以及无效汇率', async () => {
  const invalid = [quote('CNY', 7, '2026-12-24', 'EUR'), quote('CNY', 7, '2026-12-25'),
    quote('CNY', 7, '2026-11-31'), quote('CNY', 7, '2026-12-17'), quote('CNY', '7'),
    quote('EUR', -3), quote('JPY', 0), quote('__proto__', 1)];
  for (const payload of [
    ...invalid.map(row => [row]), { rates: { CNY: 7 } }, []
  ]) {
    const read = createRateReader({ now: () => time, fetchRates: async () => ok(payload) });
    assert.equal((await read()).status, 'unavailable');
  }
  const read = createRateReader({ now: () => time, fetchRates: async () => ok([
    ...invalid, quote(), quote('CNY', 7.2, '2026-12-23')
  ]) });
  assert.deepEqual((await read()).rates, { USD: 1, CNY: 7 });
});

test('遇到限流后一小时内不重复调用供应商', async () => {
  let clock = time, calls = 0;
  const read = createRateReader({ now: () => clock,
    fetchRates: async () => { calls++; return { ok: false, status: 429 }; }
  });
  assert.equal((await read()).status, 'unavailable');
  clock += hour - 1;
  assert.equal((await read()).status, 'unavailable');
  assert.equal(calls, 1);
  clock++;
  await read();
  assert.equal(calls, 2);
});

test('按美元基准交叉换算，保留小数精度且不改原币金额', () => {
  const convert = createConverter({ USD: 1, CNY: 7, EUR: 0.8, IRR: 1e5 }, 'CNY');
  assert.equal(convert('10.005', 'USD'), '70.03500000000000');
  assert.equal(convert('0.01', 'EUR'), '0.08750000000000');
  assert.equal(convert('1.00000000000001', 'CNY'), '1.00000000000001');
  assert.equal(convert('0', 'XYZ'), '0');
  assert.equal(convert('10', 'XYZ'), null);
  assert.equal(createConverter({ USD: 1, CNY: 7 }, 'USD')('1', 'CNY'), '0.14285714285714');
});
