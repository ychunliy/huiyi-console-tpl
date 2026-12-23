const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, parseOptions, readShopStats } = require('../services/shop-stats.service');
const today = '2026-12-18';
const options = query => parseOptions({ rangeDays: '7', ...query }, today);
const c = (fields = {}) => ({ stat_date: today, platform: 'shopify', shop_name: 'Test',
  status_code: 'paid', currency: 'USD', paid_amount: '10.10', is_counted: 1, refund_amount: 0, ...fields });
const b = (fields = {}) => ({ stat_date: today, department: 'Test', sales_person: '陈琳', status: '已核准',
  currency: null, total_amount: 100, refund_amount: 0, ...fields });
const sum = values => values.reduce((a, v) => a + v, 0);

test('币种选项跟随平台，平台列表仍包含全部可选平台', () => {
  const rows = [c(), c({ platform: 'alibaba1688', currency: 'CNY' })];
  const metadata = [...rows, { platform: 'b2b', currency: null }];
  const shopify = buildReport(rows, [b()], metadata, options({ platform: 'shopify' }));
  assert.deepEqual(shopify.currencies, ['USD']);
  assert.deepEqual(shopify.platforms, ['alibaba1688', 'b2b', 'shopify']);
  assert.equal(shopify.selectedCurrency, 'USD');
  assert.equal(shopify.totals.sales, 10.1);
  assert.deepEqual(buildReport(rows, [b()], metadata, options()).currencies, ['CNY', 'USD']);
  assert.deepEqual(buildReport(rows, [b()], metadata, options({ platform: 'b2b' })).currencies, []);
});

test('币种选项只来自本期可计金额的订单，不显示未归组、上期或筛选排除的币种', () => {
  const bRows = [
    b({ currency: 'USD', total_amount: 200 }),
    b({ currency: 'CNY', total_amount: 0 }),
    b({ currency: 'HKD', sales_person: '未归组人员' }),
    b({ currency: 'EUR', stat_date: '2026-12-11' }),
    b({ currency: 'JPY', status: '已作废' }),
    b({ currency: 'GBP', total_amount: null }),
    b({ currency: 'CAD', status: '待核准' }),
  ];
  const cRows = [c({ currency: 'AUD', is_counted: 0 })];
  const metadata = [{ platform: 'b2b' }, { platform: 'shopify' }];
  const report = buildReport(cRows, bRows, metadata,
    options({ platform: 'b2b', shipping: 'shipped', currency: 'HKD' }));
  assert.deepEqual(report.currencies, ['CNY', 'USD']);
  assert.deepEqual(report.platforms, ['b2b', 'shopify']);
  assert.equal(report.selectedCurrency, 'CNY');
  assert.equal(report.totals.sales, 0);
  assert.equal(report.totals.aov, 0);
  const usd = buildReport(cRows, bRows, metadata, options({ platform: 'b2b', currency: 'USD' }));
  assert.equal(usd.selectedCurrency, 'USD');
  assert.equal(usd.totals.sales, 200);
  const empty = buildReport(cRows, bRows, metadata, options({ platform: 'shopify', performanceOnly: '1', currency: 'AUD' }));
  assert.deepEqual(empty.currencies, []);
  assert.equal(empty.selectedCurrency, null);
  assert.equal(empty.totals.sales, null);
});

test('本期与前一期按自然日划分，补齐空日期，按同币种对比', () => {
  const report = buildReport(['04', '05', '11', '12', '13', '18', '19'].map(day => c({
    stat_date: `2026-12-${day}`, paid_amount: day === '18' ? '0.10' : '0.20'
  })), [], [], options());
  assert.deepEqual(report.period, { start: '2026-12-12', end: today, previousStart: '2026-12-05', previousEnd: '2026-12-11' });
  assert.equal(report.previous.orders, 2);
  assert.equal(report.totals.sales, 0.5);
  assert.equal(report.deltas.orders, 50);
  assert.ok(Math.abs(report.deltas.sales - 25) < 1e-8);
  assert.equal(report.shopStats[0].salesDelta, report.deltas.sales);
  assert.deepEqual(report.trend.map(day => day.orders), [1, 1, 0, 0, 0, 0, 1]);
  assert.equal(sum(report.trend.map(day => day.sales)), report.totals.sales);
});

test('订单全量计数，金额按有效状态及币种隔离，业绩选项只影响C端金额', () => {
  const rows = [c(), c({ currency: 'EUR', paid_amount: 600 }), c({ is_counted: 0 }),
    c({ status_code: 'cancelled', refund_amount: '5' }), c({ paid_amount: null }), c({ paid_amount: -1 })];
  const bRows = [b(), b({ currency: 'USD', status: '已作废', ship_status: '已发货' }), b({ currency: 'USD' })];
  const report = buildReport(rows, bRows, [], options());
  assert.equal(report.selectedCurrency, 'USD');
  assert.equal(report.totals.orders, 9);
  assert.equal(report.totals.sales, 120.2);
  assert.equal(report.totals.amountOrders, 3);
  assert.equal(report.totals.aov, 120.2 / 3);
  assert.equal(report.totals.refundRate, 1 / 9 * 100);
  assert.equal(report.coverage.unknownCurrencyOrders, 1);
  assert.equal(report.shopStats.length, 6);
  assert.equal(report.shopStats.filter(g => g.orders).length, 2);
  assert.equal(report.statuses.find(s => s.key === 'shipped').count, 2);
  assert.equal(report.statuses.find(s => s.key === 'cancelled').count, 2);
  assert.equal(sum(report.statuses.map(s => s.count)), report.totals.orders);
  for (const [index, day] of report.trend.entries()) {
    assert.equal(sum(report.shopStats.map(s => s.trendValues[index])), day.orders);
  }
  const eur = buildReport(rows, bRows, [], options({ currency: 'EUR' }));
  assert.equal(eur.totals.sales, 600);
  assert.equal(eur.totals.orders, 9);
  const counted = buildReport(rows, bRows, [], options({ currency: 'USD', performanceOnly: '1' }));
  assert.equal(counted.totals.sales, 110.1);
  assert.deepEqual(counted.statuses, report.statuses);
});

test('B端无币种或无退款记录不冒充零元，同名店铺按平台独立，地区规范化', () => {
  const rows = [c({ province: '广东省' }), c({ platform: 'tmall', country: 'United States' })];
  const bRows = [b({ refund_amount: null, province: '广东', country: '中国' })];
  const report = buildReport(rows, bRows, [], options({ platform: 'b2b' }));
  assert.equal(report.totals.orders, 1);
  assert.equal(report.totals.sales, null);
  assert.equal(report.totals.refundRate, null);
  assert.equal(report.deltas.sales, null);
  assert.equal(report.selectedCurrency, null);
  assert.ok(report.trend.every(day => day.sales === null));
  const combined = buildReport(rows, bRows, [], options());
  assert.equal(combined.shopStats.length, 7);
  assert.equal(combined.shopStats.filter(g => g.orders).length, 3);
  assert.deepEqual(combined.topRegions, [{ name: '广东', count: 2 }, { name: '美国', count: 1 }]);
  assert.equal(buildReport(rows, bRows, [], options({ platform: 'shopify' })).totals.orders, 1);
});

test('客单价按左闭右开区间统计，零元属于有效金额', () => {
  const rows = [0, 49.99, 50, 100, 200, 300, 500, 1000, 2000].map(paid_amount => c({ paid_amount }));
  const report = buildReport(rows, [], [], options());
  assert.deepEqual(report.priceBands.map(band => band.count), [2, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(report.totals.amountOrders, rows.length);
  assert.equal(buildReport([rows[0]], [], [], options()).totals.sales, 0);
});

test('仅查询用户有权读取的来源，查询失败后回滚并释放连接', async () => {
  const calls = [];
  const connection = {
    query: async (sql, params) => { calls.push({ sql, params }); return [[]]; },
    commit: async () => calls.push('commit'), rollback: async () => calls.push('rollback'), release: () => calls.push('release')
  };
  const db = { getConnection: async () => connection };
  await readShopStats(db, options(), ['b2b_orders']);
  assert.match(calls[0].sql, /READ ONLY/);
  assert.match(calls[1].sql, /FROM b2b_orders/);
  assert.deepEqual(calls[1].params, ['2026-12-05', '2026-12-19']);
  assert.ok(!calls.some(call => /FROM orders/.test(call.sql)));
  assert.deepEqual(calls.slice(-2), ['commit', 'release']);
  connection.query = async sql => { if (sql.includes('FROM orders')) throw new Error('DB error'); };
  await assert.rejects(readShopStats(db, options(), ['orders']), /DB error/);
  assert.deepEqual(calls.slice(-2), ['rollback', 'release']);
});

test('不支持的筛选值返回400', () => {
  for (const query of [{ shipping: 'invalid' }, { shipping: ['shipped'] }, { rangeDays: 31 }, { rangeDays: [7] }, { currency: 'all' }, { platform: [] }, { performanceOnly: 'yes' }]) {
    assert.throws(() => options(query), { status: 400 });
  }
});

test('默认全部时间覆盖跨年历史，月趋势补零且无上期，金额仍分币种', () => {
  const rows = [c({ stat_date: '2025-12-31', platform: 'tmall', currency: 'CNY' }),
    c({ stat_date: '2026-02-01' }), c({ stat_date: '2026-02-28' })];
  const report = buildReport(rows, [b()], [], parseOptions({}, today));
  assert.equal(report.rangeDays, 'all');
  assert.equal(report.trendUnit, 'month');
  assert.deepEqual(report.period, { start: '2025-12-31', end: today, previousStart: null, previousEnd: null });
  assert.equal(report.totals.orders, 4);
  assert.equal(report.totals.sales, 20.2);
  assert.equal(report.trend.length, 13);
  assert.deepEqual(report.trend.slice(0, 3).map(d => d.orders), [1, 0, 2]);
  assert.equal(sum(report.trend.map(d => d.orders)), report.totals.orders);
  assert.ok(Object.values(report.deltas).every(d => d === null));
  for (const s of report.shopStats) assert.equal(sum(s.trendValues), s.orders);
  const tmall = buildReport(rows, [b()], [], options({ rangeDays: 'all', platform: 'tmall' }));
  assert.equal(tmall.trendUnit, 'day');
  assert.equal(tmall.trend.length, 1);
  assert.equal(tmall.selectedCurrency, 'CNY');
});

test('全部时间无日期订单只计入汇总，空库不生成虚假日期', () => {
  const opts = parseOptions({ rangeDays: 'all' }, today);
  const report = buildReport([c({ stat_date: null })], [], [], opts);
  assert.equal(report.coverage.undatedOrders, 1);
  assert.equal(report.totals.orders, 1);
  assert.deepEqual(report.trend, []);
  assert.deepEqual(buildReport([], [], [], opts).trend, []);
});

test('发货筛选覆盖两端、本期及上期，取消和其他状态不归入未发货', () => {
  const rows = ['shipped', 'completed', 'paid', 'pending', 'cancelled', 'other'].map(status_code => c({ status_code }));
  rows.push(c({ stat_date: '2026-12-11', status_code: 'completed' }), c({ stat_date: '2026-12-11', status_code: 'paid' }));
  const bRows = [b(), b({ status: '待核准' }), b({ status: '已作废' })];
  const run = query => buildReport(rows, bRows, [], options(query));
  assert.equal(run({}).totals.orders, 9);
  const shipped = run({ shipping: 'shipped' });
  const unshipped = run({ shipping: 'unshipped' });
  assert.deepEqual(shipped.totals, { orders: 3, amountOrders: 2, sales: 20.2, aov: 10.1, refunds: 0, refundKnown: 3, refundRate: 0 });
  assert.equal(unshipped.totals.orders, 3);
  assert.equal(unshipped.totals.sales, 10.1);
  assert.equal(shipped.previous.orders, 1);
  assert.equal(unshipped.previous.orders, 1);
  assert.equal(shipped.deltas.sales, 100);
  assert.equal(sum(unshipped.trend.map(d => d.orders)), 3);
  assert.equal(sum(shipped.priceBands.map(band => band.count)), 2);
  assert.equal(sum(shipped.topRegions.map(region => region.count)), 3);
  assert.equal(run({ shipping: 'shipped', platform: 'b2b' }).totals.orders, 1);
  assert.equal(run({ shipping: 'unshipped', platform: 'shopify' }).shopStats[0].orders, 2);
});

test('全部平台报表的本期和上期均排除未归组 B 端订单，C 端仍正常统计', () => {
  const previousDate = '2026-12-11';
  const excluded = { sales_person: '未归组人员', currency: 'EUR', refund_amount: 50, total_amount: 500 };
  const report = buildReport([c()], [
    b({ currency: 'USD' }), b(excluded), b(excluded),
    b({ stat_date: previousDate, currency: 'USD' }), b({ ...excluded, stat_date: previousDate })
  ], [], options());

  assert.equal(report.coverage.unassignedBOrders, 2);
  assert.equal(report.coverage.cOrders, 1);
  assert.equal(report.coverage.bOrders, 1);
  assert.equal(report.selectedCurrency, 'USD');
  assert.equal(report.totals.orders, 2);
  assert.equal(report.totals.sales, 110.1);
  assert.equal(report.totals.refunds, 0);
  assert.equal(report.previous.orders, 1);
  assert.equal(report.previous.sales, 100);
});
