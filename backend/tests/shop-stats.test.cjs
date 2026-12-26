const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, parseOptions, readShopStats } = require('../services/shop-stats.service');
const { PAID_SQL } = require('../services/cend-order-status.service');
const today = '2026-12-18';
const options = query => parseOptions({ rangeDays: '7', ...query }, today);
const c = (fields = {}) => ({ stat_date: today, platform: 'shopify', shop_name: 'Test',
  status_code: 'shipped', currency: 'USD', paid_amount: '10.10', is_counted: 1, refund_amount: 0, ...fields });
const b = (fields = {}) => ({ stat_date: today, department: 'Test', sales_person: '陈琳', status: '已核准',
  currency: null, total_amount: 100, refund_amount: 0, ...fields });
const sum = values => values.reduce((a, v) => a + v, 0);
const fx = { source: 'Test FX', status: 'fresh', dates: { CNY: today, EUR: '2026-12-17', CAD: '2026-12-16' },
  rates: { USD: 1, CNY: 7, EUR: 0.8, CAD: 1.25 } };

test('已付款只统计指定渠道且不混入已发货或B端，未核实实付不能计入金额', () => {
  const rows = [
    c(),
    c({ status_code: 'paid', cend_paid: 1 }),
    c({ platform: 'amazon', status_code: 'paid', cend_paid: 1 }),
    c({ platform: 'jd', status_code: 'paid', cend_paid: 1, currency: null, paid_amount: null }),
    c({ platform: 'douyin', status_code: 'paid', cend_paid: 1, currency: null, paid_amount: null }),
    c({ platform: 'tmall', status_code: 'paid' }),
    c({ platform: 'alibaba1688', status_code: 'paid' }),
    c({ platform: 'jd', status_code: 'paid' }),
    c({ status_code: 'cancelled' })
  ];
  const report = buildReport(rows, [b({ status: '已审核', currency: 'USD' })], rows, options({ shipping: 'paid' }));
  assert.equal(report.totals.orders, 4);
  assert.equal(report.totals.amountOrders, 1);
  assert.equal(report.totals.sales, 10.1);
  assert.equal(report.totals.refundRate, null);
  assert.equal(report.coverage.bOrders, 0);
  assert.equal(report.statuses.find(s => s.key === 'paid').count, 4);
});

test('已付款报表复用订单列表的 SQL 条件，不查询B端订单明细', async () => {
  const calls = [];
  const connection = {
    async query(sql) { calls.push(sql); return [[]]; },
    async commit() {},
    release() {}
  };
  await readShopStats({ getConnection: async () => connection }, options({ shipping: 'paid' }), ['orders', 'b2b_orders']);
  assert.ok(calls.some(sql => sql.includes(`FROM orders WHERE ${PAID_SQL}`)));
  assert.ok(!calls.some(sql => sql.includes('DATE_FORMAT(biz_date')));
});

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

test('自动默认人民币，即使美元订单更多；仍支持手动选择和按数据回退', () => {
  const rows = [c({ paid_amount: 10 }), c({ paid_amount: 20 }),
    c({ currency: 'CNY', paid_amount: 35, platform: 'tmall' })];
  const run = query => buildReport(rows, [], [], options(query), null, fx);
  const auto = run({});
  assert.equal(auto.selectedCurrency, 'CNY');
  assert.equal(auto.totals.sales, 245);
  assert.equal(auto.totals.orders, 3);
  assert.equal(run({ currency: 'USD' }).selectedCurrency, 'USD');
  const usdOnly = run({ platform: 'shopify' });
  assert.equal(usdOnly.selectedCurrency, 'USD');
  assert.deepEqual(usdOnly.currencies, ['USD']);
});

test('全部平台即使没有 CNY 订单也能折算为 CNY，不过滤订单', () => {
  const rows = [c({ paid_amount: 10 }), c({ paid_amount: 5, stat_date: '2026-12-11' })];
  const run = query => buildReport(rows, [], [], options(query), null, fx);
  const cny = run({ currency: 'CNY' });
  assert.equal(cny.selectedCurrency, 'CNY');
  assert.deepEqual(cny.currencies, ['USD']);
  assert.equal(cny.totals.orders, 1);
  assert.equal(cny.totals.sales, 70);
  assert.equal(cny.previous.sales, 35);
  assert.equal(run({ currency: 'USD' }).totals.sales, 10);
  assert.equal(run({ currency: 'EUR' }).selectedCurrency, 'CNY');
  assert.equal(run({ platform: 'shopify', currency: 'CNY' }).selectedCurrency, 'USD');
  const empty = run({ currency: 'CNY', startDate: '2026-12-06', endDate: '2026-12-07' });
  assert.equal(empty.selectedCurrency, 'CNY');
  assert.deepEqual(empty.currencies, []);
  assert.equal(empty.totals.sales, null);
  assert.equal(empty.exchangeRate.status, 'not_needed');
  const noQuote = buildReport(rows, [], [], options({ currency: 'CNY' }));
  assert.equal(noQuote.selectedCurrency, 'CNY');
  assert.equal(noQuote.totals.sales, null);
  assert.equal(noQuote.exchangeRate.current.missingRateOrders, 1);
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
    options({ platform: 'b2b', shipping: 'shipped', currency: 'HKD' }), null, fx);
  assert.deepEqual(report.currencies, ['CNY', 'USD']);
  assert.deepEqual(report.platforms, ['b2b', 'shopify']);
  assert.equal(report.selectedCurrency, 'CNY');
  assert.equal(report.totals.sales, 1400);
  assert.equal(report.totals.aov, 700);
  // Zero in another currency does not need a rate.
  const usd = buildReport(cRows, bRows, metadata, options({ platform: 'b2b', currency: 'USD', shipping: 'shipped' }));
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

test('指定日期只统计当天的 B 端个人销售，与前一天按相同币种对比', () => {
  const date = '2026-12-10';
  const report = buildReport([c({ stat_date: date, currency: 'CNY' })], [
    b({ stat_date: '2026-12-08', currency: 'CNY', total_amount: 1000 }),
    b({ stat_date: '2026-12-09', currency: 'CNY', total_amount: 50 }),
    b({ stat_date: date, currency: 'EUR', total_amount: 500 }),
    b({ stat_date: date, currency: 'CNY', total_amount: 120 }),
    b({ stat_date: date, currency: 'CNY', total_amount: 200, status: '待发货' }),
    b({ stat_date: date, currency: 'CNY', total_amount: 300, sales_person: '未归组人员' }),
    b({ stat_date: '2026-12-11', currency: 'CNY', total_amount: 900 }),
    b({ stat_date: null, currency: 'CNY', total_amount: 800 })
  ], [], options({ startDate: date, endDate: date, platform: 'b2b', currency: 'CNY', shipping: 'shipped' }), null, fx);
  assert.equal(report.rangeDays, 1);
  assert.deepEqual(report.period, { start: date, end: date, previousStart: '2026-12-09', previousEnd: '2026-12-09' });
  assert.equal(report.previous.sales, 50);
  assert.equal(report.coverage.unassignedBOrders, 1);
  assert.deepEqual(report.trend, [{ date, orders: 2, sales: 4495 }]);
  const member = report.shopStats.flatMap(group => group.members).find(person => person.name === '陈琳');
  assert.deepEqual(member, { name: '陈琳', orders: 2, amountOrders: 2, sales: 4495, avgValue: 2247.5 });
});

test('指定无订单日期时仍返回当天，不退回全部时间', () => {
  const date = '2026-12-10';
  const report = buildReport([c()], [b()], [], options({ date }));
  assert.equal(report.period.start, date);
  assert.equal(report.period.end, date);
  assert.equal(report.totals.orders, 0);
  assert.deepEqual(report.trend, [{ date, orders: 0, sales: null }]);
});

test('B端组和个人图表按同一日期、状态和币种口径汇总', () => {
  const date = '2026-12-17';
  const snapshot = { members: { 'GR海外代理销售': ['靖哲'] } };
  const rows = [
    b({ currency: 'USD', total_amount: 10, province: '广东省', stat_date: date }),
    b({ currency: 'CNY', total_amount: 30, province: '广东省' }),
    b({ currency: 'CNY', total_amount: 300, province: '福建省', sales_person: '徐逸玲', status: '已完成' }),
    b({ currency: 'CNY', total_amount: 500, country: 'Germany', sales_person: '靖庆哲' }),
    b({ currency: 'CNY', total_amount: 900, sales_person: '未归组人员' }),
    b({ currency: 'CNY', total_amount: 800, status: '待发货' }),
    b({ currency: 'CNY', total_amount: 80, stat_date: '2026-12-16', refund_amount: 5 }),
    b({ currency: 'CNY', total_amount: 220, stat_date: '2026-12-16', sales_person: '徐逸玲' })
  ];
  const run = query => buildReport([c()], rows, [], options({ startDate: date, endDate: today,
    shipping: 'shipped', currency: 'CNY', ...query }), snapshot, fx);
  const report = run({ platform: 'b2b' });
  const group = name => report.salesDetails[report.shopStats.find(team => team.shopName === name).id];
  const mk = group('MK内贸二组');
  const chen = mk.members['陈琳'];
  assert.equal(report.totals.orders, 4);
  assert.equal(mk.summary.totals.orders, 3);
  assert.equal(mk.summary.totals.sales, 400);
  assert.equal(mk.summary.statuses.find(s => s.key === 'completed').count, 1);
  assert.equal(chen.totals.orders, 2);
  assert.equal(chen.totals.sales, 100);
  assert.equal(chen.totals.aov, 50);
  assert.equal(chen.totals.refundRate, 0);
  assert.deepEqual(chen.deltas, { orders: 100, sales: 25, aov: -37.5, refundRate: -100 });
  assert.equal(mk.summary.deltas.orders, 50);
  assert.equal(chen.statuses.find(s => s.key === 'completed').count, 0);
  assert.equal(chen.statuses.find(s => s.key === 'shipped').count, 2);
  assert.deepEqual(chen.trend, [{ date, orders: 1, sales: 70 }, { date: today, orders: 1, sales: 30 }]);
  assert.deepEqual(chen.topRegions, [{ name: '广东', count: 2 }]);
  assert.deepEqual(mk.summary.topRegions, [{ name: '广东', count: 2 }, { name: '福建', count: 1 }]);
  assert.deepEqual(chen.priceBands.slice(0, 2).map(band => band.count), [1, 1]);
  assert.equal(group('GR海外代理销售').members['靖哲'].totals.orders, 1);
  assert.equal(group('GR海外代理销售').members['靖庆哲'], undefined);
  const empty = group('MK内贸一组').members['潘文斌'];
  assert.equal(empty.totals.orders, 0);
  assert.equal(empty.totals.sales, null);
  assert.deepEqual(empty.topRegions, []);
  assert.ok(Object.values(empty.deltas).every(value => value === null));
  assert.equal(run({ platform: 'all' }).salesDetails, undefined);
});

test('自选日期范围含首尾两天，B 端个人汇总和同长度上期使用相同口径', () => {
  const startDate = '2026-11-30', endDate = '2026-12-02';
  const dates = ['2026-11-26', '2026-11-27', '2026-11-29', startDate, endDate, '2026-12-03'];
  const report = buildReport([c({ stat_date: startDate, currency: 'CNY' })], dates.map(stat_date =>
    b({ stat_date, currency: 'CNY', total_amount: 125 })), [], options({ startDate, endDate, platform: 'b2b' }));
  assert.equal(report.rangeDays, 3);
  assert.deepEqual(report.period, { start: startDate, end: endDate, previousStart: '2026-11-27', previousEnd: '2026-11-29' });
  assert.deepEqual(report.trend.map(row => [row.date, row.orders]), [[startDate, 1], ['2026-12-01', 0], [endDate, 1]]);
  assert.equal(report.previous.orders, 2);
  assert.equal(report.totals.sales, 250);
  const member = report.shopStats.flatMap(group => group.members).find(person => person.name === '陈琳');
  assert.deepEqual(member, { name: '陈琳', orders: 2, amountOrders: 2, sales: 250, avgValue: 125 });
});

test('长日期范围按月显示趋势，但首尾月份仍只统计所选日期', () => {
  const startDate = '2026-09-03', endDate = '2026-12-12';
  const dates = ['2026-09-02', startDate, endDate, '2026-12-13'];
  const report = buildReport(dates.map(stat_date => c({ stat_date })), [], [], options({ startDate, endDate }));
  assert.equal(report.trendUnit, 'month');
  assert.deepEqual(report.trend.map(row => [row.date, row.orders]), [['2026-09', 1], ['2026-10', 0], ['2026-11', 0], ['2026-12', 1]]);
  assert.equal(report.previous.orders, 1);
});

test('C端只计已发货，金额统一换算，业绩选项只影响C端金额', () => {
  const rows = [c(), c({ currency: 'EUR', paid_amount: 600 }), c({ is_counted: 0 }),
    c({ status_code: 'cancelled', refund_amount: '5' }), c({ paid_amount: null }), c({ paid_amount: -1 })];
  const bRows = [b({ total_amount: null }), b({ currency: 'USD', status: '已作废', ship_status: '已发货' }), b({ currency: 'USD' })];
  const report = buildReport(rows, bRows, [], options(), null, fx);
  assert.equal(report.selectedCurrency, 'USD');
  assert.equal(report.totals.orders, 8);
  assert.equal(report.totals.sales, 870.2);
  assert.equal(report.totals.amountOrders, 4);
  assert.equal(report.totals.aov, 870.2 / 4);
  assert.equal(report.totals.refundRate, 0);
  assert.equal(report.coverage.unknownCurrencyOrders, 1);
  assert.equal(report.shopStats.length, 6);
  assert.equal(report.shopStats.filter(g => g.orders).length, 2);
  assert.equal(report.statuses.find(s => s.key === 'shipped').count, 7);
  assert.equal(report.statuses.find(s => s.key === 'cancelled').count, 1);
  assert.equal(sum(report.statuses.map(s => s.count)), report.totals.orders);
  for (const [index, day] of report.trend.entries()) {
    assert.equal(sum(report.shopStats.map(s => s.trendValues[index])), day.orders);
  }
  const eur = buildReport(rows, bRows, [], options({ currency: 'EUR' }), null, fx);
  assert.equal(eur.totals.sales, 696.16);
  assert.equal(eur.totals.orders, 8);
  const counted = buildReport(rows, bRows, [], options({ currency: 'USD', performanceOnly: '1' }), null, fx);
  assert.equal(counted.totals.sales, 860.1);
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
  await readShopStats(db, options(), ['orders']);
  const orderQuery = calls.find(call => /FROM orders WHERE/.test(call.sql));
  assert.match(orderQuery.sql, /WHERE status_code = 'shipped' AND order_time >= \? AND order_time < \?/);
  assert.deepEqual(orderQuery.params, ['2026-12-05', '2026-12-19']);
  connection.query = async sql => { if (sql.includes('FROM orders')) throw new Error('DB error'); };
  await assert.rejects(readShopStats(db, options(), ['orders']), /DB error/);
  assert.deepEqual(calls.slice(-2), ['rollback', 'release']);
});

test('不支持的筛选值返回400', () => {
  for (const query of [{ shipping: 'invalid' }, { shipping: ['shipped'] }, { rangeDays: 31 }, { rangeDays: [7] }, { currency: 'all' }, { platform: [] }, { performanceOnly: 'yes' },
    ...['2026-12-19', '2026-02-29', '2026-04-31', '2026-12-1', '2026-12-10T10:00:00Z', '', null, [today]].map(date => ({ date }))]) {
    assert.throws(() => options(query), { status: 400 });
  }
  assert.equal(options({ date: today }).endDate, today);
  assert.equal(options({ date: '2024-02-29' }).days, 1);
});

test('自选范围拒绝缺失、颠倒、未来或无效日期', () => {
  for (const query of [{ startDate: today }, { endDate: today }, { startDate: today, endDate: '2026-12-17' },
    { startDate: today, endDate: '2026-12-19' }, { startDate: ['2026-12-17'], endDate: today },
    { startDate: '2026-04-31', endDate: today }, { startDate: today, endDate: today, date: today }]) {
    assert.throws(() => options(query), { status: 400 });
  }
});

test('范围查询读取含上期的最小日期区间，分别按 B 端业务日期和 C 端下单日期', async () => {
  const calls = [];
  const connection = {
    query: async (sql, params) => { calls.push({ sql, params }); return [[]]; },
    commit: async () => {}, release: () => {}
  };
  await readShopStats({ getConnection: async () => connection }, options({ startDate: '2026-12-01', endDate: '2026-12-03' }), ['orders', 'b2b_orders']);
  for (const pattern of [/FROM b2b_orders WHERE biz_date >= \? AND biz_date < \?/, /FROM orders WHERE status_code = 'shipped' AND order_time >= \? AND order_time < \?/]) {
    assert.deepEqual(calls.find(call => pattern.test(call.sql))?.params, ['2026-11-28', '2026-12-04']);
  }
});

test('默认全部时间覆盖跨年历史，月趋势补零且无上期，金额统一换算', () => {
  const rows = [c({ stat_date: '2025-12-31', platform: 'tmall', currency: 'CNY', paid_amount: 70 }),
    c({ stat_date: '2026-02-01' }), c({ stat_date: '2026-02-28' })];
  const report = buildReport(rows, [b({ total_amount: null })], [], parseOptions({}, today), null, fx);
  assert.equal(report.rangeDays, 'all');
  assert.equal(report.trendUnit, 'month');
  assert.deepEqual(report.period, { start: '2025-12-31', end: today, previousStart: null, previousEnd: null });
  assert.equal(report.totals.orders, 4);
  assert.equal(report.selectedCurrency, 'CNY');
  assert.equal(report.totals.sales, 211.4);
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

test('C端本期与上期严格只计已发货，B端原有状态筛选不变', () => {
  const rows = ['shipped', 'completed', 'paid', 'pending', 'cancelled', 'other'].map(status_code => c({ status_code }));
  rows.push(...['shipped', 'completed', 'paid'].map(status_code => c({ stat_date: '2026-12-11', status_code })));
  const bRows = [b({ total_amount: null }), b({ status: '已完成', total_amount: null }),
    b({ status: '待核准', currency: 'USD' }), b({ status: '已作废' })];
  const run = query => buildReport(rows, bRows, [], options(query));
  assert.equal(run({}).totals.orders, 5);
  assert.equal(run({ platform: 'shopify' }).totals.orders, 1);
  const shipped = run({ shipping: 'shipped' });
  const unshipped = run({ shipping: 'unshipped' });
  assert.deepEqual(shipped.totals, { orders: 3, amountOrders: 1, sales: 10.1, aov: 10.1, refunds: 0, refundKnown: 3, refundRate: 0 });
  assert.equal(unshipped.totals.orders, 1);
  assert.equal(unshipped.totals.sales, 100);
  assert.equal(shipped.previous.orders, 1);
  assert.equal(unshipped.previous.orders, 0);
  assert.equal(shipped.deltas.sales, 0);
  assert.equal(sum(unshipped.trend.map(d => d.orders)), 1);
  assert.equal(sum(shipped.priceBands.map(band => band.count)), 1);
  assert.equal(sum(shipped.topRegions.map(region => region.count)), 3);
  assert.equal(run({ shipping: 'shipped', platform: 'b2b' }).totals.orders, 2);
  assert.equal(run({ shipping: 'unshipped', platform: 'shopify' }).totals.orders, 0);
});

test('每个C端平台均排除非已发货订单，平台选项仍保留', () => {
  const platforms = ['amazon', 'shopify', 'douyin', 'tmall', 'jd', 'alibaba1688', 'jushuitan'];
  const rows = platforms.flatMap(platform => ['shipped', 'completed', 'paid', 'pending', 'cancelled', 'other', null]
    .map(status_code => c({ platform, status_code, refund_amount: status_code === 'shipped' ? 0 : 5 })));
  const report = buildReport(rows, [], rows, options());
  assert.deepEqual(report.platforms, [...platforms].sort());
  assert.equal(report.coverage.cOrders, platforms.length);
  assert.equal(report.totals.refunds, 0);
  assert.ok(report.shopStats.every(shop => shop.orders === 1));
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

test('切换展示币种不筛掉订单，跨币种汇率用于本期、上期和所有金额图表', () => {
  const rows = [c({ paid_amount: 10 }), c({ currency: 'CNY', paid_amount: 140 }),
    c({ currency: 'CNY', stat_date: '2026-12-11', paid_amount: 70 })];
  for (const [currency, sales, prior, bands] of [
    ['USD', 30, 10, [2, 0, 0]], ['CNY', 210, 70, [0, 1, 1]]
  ]) {
    const report = buildReport(rows, [], [], options({ currency }), null, fx);
    assert.equal(report.selectedCurrency, currency);
    assert.deepEqual(report.currencies, ['CNY', 'USD']);
    assert.equal(report.totals.orders, 2);
    assert.equal(report.totals.amountOrders, 2);
    assert.equal(report.totals.sales, sales);
    assert.equal(report.totals.aov, sales / 2);
    assert.equal(report.previous.sales, prior);
    assert.equal(report.deltas.sales, 200);
    assert.equal(report.shopStats[0].salesDelta, 200);
    assert.equal(report.shopStats[0].sales, sales);
    assert.equal(sum(report.trend.map(day => day.sales)), sales);
    assert.deepEqual(report.priceBands.slice(0, 3).map(band => band.count), bands);
    assert.equal(report.exchangeRate.quoteDateFrom, today);
    assert.equal(report.exchangeRate.quoteDateTo, today);
  }
  assert.deepEqual(rows.map(row => row.paid_amount), [10, 140, 70]);
});

test('报价日期范围只包含本期和上期实际用到的汇率', () => {
  const report = buildReport([c({ currency: 'CNY' }), c({ currency: 'EUR', stat_date: '2026-12-11' })],
    [], [], options(), null, fx);
  assert.equal(report.exchangeRate.quoteDateFrom, fx.dates.EUR);
  assert.equal(report.exchangeRate.quoteDateTo, fx.dates.CNY);
});

test('缺汇率或原币种的期间不展示部分总额，订单数仍完整', () => {
  const rows = [c(), c({ currency: 'XYZ' }), c({ currency: null })];
  const report = buildReport(rows, [], [], options({ currency: 'USD' }), null, fx);
  assert.equal(report.totals.orders, 3);
  assert.equal(report.totals.sales, null);
  assert.equal(report.totals.aov, null);
  assert.equal(report.shopStats[0].sales, null);
  assert.ok(report.trend.every(day => day.sales === null));
  assert.ok(report.priceBands.every(band => band.count === 0));
  assert.deepEqual(report.exchangeRate.current, {
    incomplete: true, missingCurrencyOrders: 1, missingRateOrders: 1, missingCurrencies: ['XYZ']
  });

  const previous = buildReport([c(), c({ currency: 'XYZ', stat_date: '2026-12-11' })], [], [], options(), null, fx);
  assert.equal(previous.totals.sales, 10.1);
  assert.equal(previous.previous.sales, null);
  assert.equal(previous.deltas.sales, null);
  assert.equal(previous.shopStats[0].salesDelta, null);
  assert.equal(previous.exchangeRate.previous.missingRateOrders, 1);
});

test('只有跨币种才取汇率，且取汇率时只读事务已释放', async () => {
  let rows = [c()], released = false, calls = 0;
  const connection = {
    query: async sql => [sql.includes('SELECT DATE_FORMAT') ? rows : []],
    commit: async () => {}, release: () => { released = true; }
  };
  const db = { getConnection: async () => { released = false; return connection; } };
  const getRates = async () => { assert.equal(released, true); calls++; return { ...fx, status: 'stale' }; };
  const single = await readShopStats(db, options(), ['orders'], getRates);
  assert.equal(calls, 0);
  assert.equal(single.exchangeRate.status, 'not_needed');
  assert.equal(single.totals.sales, 10.1);
  rows = [c(), c({ currency: 'CNY', paid_amount: 70 })];
  const multi = await readShopStats(db, options({ currency: 'USD' }), ['orders'], getRates);
  assert.equal(calls, 1);
  assert.equal(multi.totals.sales, 20.1);
  assert.equal(multi.exchangeRate.status, 'stale');
  const unavailable = await readShopStats(db, options(), ['orders'], async () => ({ status: 'unavailable' }));
  assert.equal(unavailable.exchangeRate.status, 'unavailable');
  assert.equal(unavailable.totals.sales, null);
});
