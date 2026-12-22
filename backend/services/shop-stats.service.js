// Read-only reports use order headers. Joining item rows would count orders twice.
const { decimalSum } = require('./b2b-excel.service');

const { salesTeams, readSnapshot } = require('./sales-teams.service');

const STATUS_KEYS = ['pending', 'paid', 'shipped', 'completed', 'cancelled', 'other'];
const SALE_STATUSES = new Set(['paid', 'shipped', 'completed']);
const PRICE_LIMITS = [50, 100, 200, 300, 500, 1000, 2000, Infinity];
const PRICE_LABELS = ['0–50', '50–100', '100–200', '200–300', '300–500', '500–1k', '1k–2k', '2k+'];
const COUNTRIES = {
  'United States': '美国', 'United Kingdom': '英国', China: '中国', Germany: '德国',
  Italy: '意大利', Japan: '日本', France: '法国', Canada: '加拿大', Australia: '澳大利亚',
  'United Arab Emirates': '阿联酋', 'Saudi Arabia': '沙特阿拉伯', Spain: '西班牙',
  Poland: '波兰', Portugal: '葡萄牙', Mexico: '墨西哥', Netherlands: '荷兰',
  Belgium: '比利时', Malaysia: '马来西亚', Philippines: '菲律宾', Austria: '奥地利',
  'South Korea': '韩国', Switzerland: '瑞士', Greece: '希腊', Sweden: '瑞典',
  Brazil: '巴西', Singapore: '新加坡', Lebanon: '黎巴嫩', Israel: '以色列',
  Qatar: '卡塔尔', Oman: '阿曼', Norway: '挪威', Slovakia: '斯洛伐克',
  Luxembourg: '卢森堡', Slovenia: '斯洛文尼亚', Croatia: '克罗地亚', Kuwait: '科威特',
  Ireland: '爱尔兰', Romania: '罗马尼亚', Colombia: '哥伦比亚', Malta: '马耳他',
  'New Zealand': '新西兰'
};

function text(value) {
  const s = String(value ?? '').trim();
  return /^(?:|null|undefined|\/\/|[-/—]+)$/i.test(s) ? '' : s;
}
function currency(value) {
  const s = text(value).toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : null;
}
function numeric(value) {
  if (!text(value)) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}
function beijingToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
// SQL formats local dates first; use UTC noon for date arithmetic to avoid shifts.
function shiftDate(day, offset) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function badRequest(message) { throw Object.assign(new Error(message), { status: 400 }); }
function parseOptions(query = {}, today = beijingToday()) {
  const { rangeDays = 'all', platform = 'all', shipping = 'all', currency: selectedCurrency = 'auto', performanceOnly = '0' } = query;
  if (!['all', 7, 30, 90, '7', '30', '90'].includes(rangeDays)) badRequest('时间范围只能选择全部时间、近7天、近30天或近90天');
  if (typeof platform !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(platform)) badRequest('平台参数无效');
  if (!['all', 'shipped', 'unshipped'].includes(shipping)) badRequest('发货状态参数无效');
  if (typeof selectedCurrency !== 'string' || (selectedCurrency !== 'auto' && !/^[A-Z]{3}$/.test(selectedCurrency))) badRequest('币种参数无效');
  if (!['0', '1', 0, 1].includes(performanceOnly)) badRequest('业绩筛选参数无效');
  return { days: rangeDays === 'all' ? 'all' : Number(rangeDays), platform, shipping, currency: selectedCurrency, performanceOnly: String(performanceOnly) === '1', today };
}
function bStatus(status, shipping) {
  const s = text(status), shipped = text(shipping);
  if (/取消|作废|关闭/.test(s)) return 'cancelled';
  if (s === '已核准') return 'shipped';
  if (/^(?:已完成|完成|交易成功)$/.test(s)) return 'completed';
  if (/^(?:已发货|已全部发货|全部发货)$/.test(shipped)) return 'shipped';
  if (/^(?:待核准|未核准|审核中|待审核|开立|已开立|待发货|未发货|已审核)$/.test(s)) return 'paid';
  return 'other';
}
function regionName(province, country) {
  const p = text(province), c = text(country);
  const name = Object.hasOwn(COUNTRIES, c) ? COUNTRIES[c] : c;
  if (name && !['中国', 'China', 'CN', 'CHN'].includes(name)) return name;
  return p.replace(/(?:壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/, '') || name || '未知';
}
function normalize(row, source, teams) {
  const b = source === 'b';
  const status = b ? bStatus(row.status, row.ship_status) : STATUS_KEYS.includes(row.status_code) ? row.status_code : 'other';
  const group = b ? teams.resolve(text(row.sales_person) || text(row.clerk)) : text(row.shop_name) || '未设置店铺';
  const platform = b ? 'b2b' : text(row.platform) || 'other';
  const amount = numeric(b ? row.total_amount : row.paid_amount);
  return {
    source, date: row.stat_date, platform, group,
    groupId: JSON.stringify([source, platform, group]), currency: currency(row.currency),
    amount, refund: numeric(row.refund_amount), status,
    region: regionName(row.province, row.country),
    counted: b || Number(row.is_counted) === 1,
    saleEligible: SALE_STATUSES.has(status) && amount !== null && amount >= 0,
    exactAmount: b ? row.total_amount : row.paid_amount
  };
}
function delta(cur, prev) { return prev ? (cur - prev) / prev * 100 : null; }
function totalAmount(rows) { return Number(decimalSum(rows.map(row => row.exactAmount))); }
function summarize(rows, moneyRows) {
  const refunds = rows.filter(row => row.refund !== null && row.refund > 0).length;
  const refundKnown = rows.filter(row => row.refund !== null).length;
  const sales = moneyRows.length ? totalAmount(moneyRows) : null;
  return {
    orders: rows.length, refunds, refundKnown,
    refundRate: rows.length && refundKnown ? refunds / rows.length * 100 : null,
    amountOrders: moneyRows.length, sales, aov: moneyRows.length ? sales / moneyRows.length : null
  };
}
function buildReport(cRows, bRows, metadata, options, snapshot = null) {
  const teams = salesTeams(snapshot);
  const { days, today, platform, performanceOnly } = options;
  const allTime = days === 'all';
  // 在划分本期和上期前统一筛选，取消、状态不明的订单只在“全部”中显示。
  const rows = [...cRows.map(row => normalize(row, 'c')), ...bRows.map(row => normalize(row, 'b', teams))].filter(row => {
    if (platform !== 'all' && row.platform !== platform) return false;
    if (options.shipping === 'shipped') return row.status === 'shipped' || row.status === 'completed';
    if (options.shipping === 'unshipped') return row.status === 'paid' || row.status === 'pending';
    return true;
  });
  // 全部时间与订单列表一致，不截断历史；缺少日期的订单只计入汇总。
  let start = null, end = null;
  if (allTime) {
    for (const { date } of rows) {
      if (!date) continue;
      if (!start || date < start) start = date;
      if (!end || date > end) end = date;
    }
  } else {
    start = shiftDate(today, 1 - days);
    end = today;
  }
  const previousStart = allTime ? null : shiftDate(start, -days);
  const previousEnd = allTime ? null : shiftDate(start, -1);
  const currentRows = allTime ? rows : rows.filter(row => row.date >= start && row.date <= end);
  const previousRows = allTime ? [] : rows.filter(row => row.date >= previousStart && row.date <= previousEnd);
  // Auto picks the most frequent eligible currency in this period, never an exchange rate.
  const eligible = row => row.currency !== null && row.saleEligible && (!performanceOnly || row.counted);
  let selectedCurrency = options.currency;
  if (selectedCurrency === 'auto') {
    const frequency = new Map();
    for (const row of currentRows) {
      if (eligible(row)) frequency.set(row.currency, (frequency.get(row.currency) || 0) + 1);
    }
    selectedCurrency = [...frequency].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))[0]?.[0] ?? null;
  }
  const isMoneyRow = row => eligible(row) && row.currency === selectedCurrency;
  const moneyRows = currentRows.filter(isMoneyRow), previousMoney = previousRows.filter(isMoneyRow);
  const totals = summarize(currentRows, moneyRows);
  const previous = summarize(previousRows, previousMoney);
  // 长期趋势按自然月汇总，短期仍按天补齐空档。
  const monthly = Boolean(allTime && start && end > shiftDate(start, 89));
  const bucket = date => monthly ? date.slice(0, 7) : date;
  const dates = [];
  if (start) {
    const cursor = new Date(start + 'T12:00:00Z');
    if (monthly) cursor.setUTCDate(1);
    while (cursor.toISOString().slice(0, 10) <= end) {
      dates.push(bucket(cursor.toISOString().slice(0, 10)));
      if (monthly) cursor.setUTCMonth(cursor.getUTCMonth() + 1);
      else cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }
  const trendGroups = new Map(dates.map(date => [date, []]));
  const groups = new Map(), regions = new Map();
  if (currentRows.some(row => row.source === 'b')) {
    for (const team of teams.groups) {
      const id = JSON.stringify(['b', 'b2b', team.name]);
      groups.set(id, { id, shopName: team.name, platform: 'b2b', pending: team.pending, rows: [] });
    }
  }
  const statuses = STATUS_KEYS.map(key => ({ key, count: 0 }));
  const statusMap = new Map(statuses.map(item => [item.key, item]));
  for (const row of currentRows) {
    if (row.date) trendGroups.get(bucket(row.date)).push(row);
    statusMap.get(row.status).count++;
    regions.set(row.region, (regions.get(row.region) || 0) + 1);
    if (!row.group) continue; // 待归组只计入汇总、整体趋势，不参与销售组排名。
    if (!groups.has(row.groupId)) groups.set(row.groupId, { id: row.groupId, shopName: row.group, platform: row.platform, rows: [] });
    groups.get(row.groupId).rows.push(row);
  }
  const previousGroups = new Map();
  for (const row of previousMoney) {
    if (!previousGroups.has(row.groupId)) previousGroups.set(row.groupId, []);
    previousGroups.get(row.groupId).push(row);
  }
  const shopStats = [...groups.values()].map(group => {
    const amountRows = group.rows.filter(isMoneyRow);
    const sales = amountRows.length ? totalAmount(amountRows) : null;
    const prior = previousGroups.get(group.id) || [];
    const countsByDate = new Map();
    for (const row of group.rows) {
      if (!row.date) continue;
      const key = bucket(row.date);
      countsByDate.set(key, (countsByDate.get(key) || 0) + 1);
    }
    return {
      id: group.id, shopName: group.shopName, platform: group.platform, pending: !!group.pending, orders: group.rows.length,
      sales, amountOrders: amountRows.length, avgValue: amountRows.length ? sales / amountRows.length : null,
      salesDelta: sales === null ? null : delta(sales, totalAmount(prior)),
      trendValues: dates.map(date => countsByDate.get(date) || 0)
    };
  }).sort((a, b) => (b.sales ?? -1) - (a.sales ?? -1) || b.orders - a.orders || a.id.localeCompare(b.id));
  const counts = PRICE_LIMITS.map(() => 0);
  for (const row of moneyRows) counts[PRICE_LIMITS.findIndex(limit => row.amount < limit)]++;
  const currencies = [...new Set(metadata.map(row => currency(row.currency)).filter(Boolean))].sort();
  const platforms = [...new Set(metadata.map(row => text(row.platform) || 'other'))].sort();
  return {
    selectedCurrency, performanceOnly, rangeDays: days, trendUnit: monthly ? 'month' : 'day',
    period: { start, end, previousStart, previousEnd },
    platforms, currencies, totals, previous,
    deltas: Object.fromEntries(['orders', 'sales', 'aov', 'refundRate'].map(key => [key,
      totals[key] === null || previous[key] === null ? null : delta(totals[key], previous[key])])),
    statuses, shopStats,
    trend: dates.map(date => {
      const day = trendGroups.get(date), dailyMoney = day.filter(isMoneyRow);
      return { date, orders: day.length, sales: moneyRows.length ? totalAmount(dailyMoney) : null };
    }),
    topRegions: [...regions].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6),
    priceBands: PRICE_LABELS.map((label, index) => ({ label, count: counts[index] })),
    coverage: {
      cOrders: currentRows.filter(row => row.source === 'c').length,
      bOrders: currentRows.filter(row => row.source === 'b').length,
      unassignedBOrders: currentRows.filter(row => row.source === 'b' && !row.group).length,
      undatedOrders: currentRows.filter(row => !row.date).length,
      unknownCurrencyOrders: currentRows.filter(row => !row.currency).length,
      missingRefundOrders: totals.orders - totals.refundKnown
    }
  };
}

async function readShopStats(db, options, sources) {
  const allTime = options.days === 'all';
  const bounds = allTime ? [] : [shiftDate(options.today, 1 - options.days * 2), shiftDate(options.today, 1)];
  const connection = await db.getConnection();
  let cRows = [], bRows = [], cMeta = [], bMeta = [], snapshot = null;
  try {
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    if (sources.includes('orders')) {
      [cRows] = await connection.query(`SELECT DATE_FORMAT(order_time, '%Y-%m-%d') stat_date,
        shop_name, platform, currency, paid_amount, refund_amount, status_code, is_counted, province,
        JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.order."国家/地区"')) country
        FROM orders ${allTime ? '' : 'WHERE order_time >= ? AND order_time < ?'}`, bounds);
      [cMeta] = await connection.query(`SELECT DISTINCT platform, currency FROM orders`);
    }
    if (sources.includes('b2b_orders')) {
      [bRows] = await connection.query(`SELECT DATE_FORMAT(biz_date, '%Y-%m-%d') stat_date,
        sales_person, clerk, currency, total_amount, refund_amount, status, ship_status, province, country
        FROM b2b_orders ${allTime ? '' : 'WHERE biz_date >= ? AND biz_date < ?'}`, bounds);
      [bMeta] = await connection.query(`SELECT DISTINCT 'b2b' platform, currency FROM b2b_orders`);
      if (bRows.length && ['all', 'b2b'].includes(options.platform)) snapshot = await readSnapshot(connection);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return buildReport(cRows, bRows, [...cMeta, ...bMeta], options, snapshot);
}

module.exports = { readShopStats, parseOptions, buildReport, shiftDate, bStatus, regionName };
