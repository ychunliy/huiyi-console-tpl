// Read-only reports use order headers. Joining item rows would count orders twice.
const { decimalSum } = require('./b2b-excel.service');

const { salesTeams, readSnapshot } = require('./sales-teams.service');
const { SOURCE, createConverter, readExchangeRates } = require('./exchange-rates.service');
const { SHIPPED_SQL, PAID_SQL } = require('./cend-order-status.service');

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
const DAY_MS = 86_400_000;
function parseDate(date, today) {
  if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || date > today) badRequest('请选择有效日期，且不能晚于今天');
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) badRequest('请选择有效日期');
  return parsed.getTime();
}
function parseOptions(query = {}, today = beijingToday()) {
  const { date, startDate, endDate, rangeDays = 'all', platform = 'all', shipping = 'all', currency: selectedCurrency = 'auto', performanceOnly = '0' } = query;
  if (!['all', 7, 30, 90, '7', '30', '90'].includes(rangeDays)) badRequest('时间范围只能选择全部时间、近7天、近30天或近90天');
  let days = rangeDays === 'all' ? 'all' : Number(rangeDays);
  if (startDate !== undefined || endDate !== undefined) {
    if (date !== undefined || startDate === undefined || endDate === undefined) badRequest('请选择完整的开始日期和结束日期');
    const start = parseDate(startDate, today), end = parseDate(endDate, today);
    if (start > end) badRequest('开始日期不能晚于结束日期');
    days = (end - start) / DAY_MS + 1;
    if (start - days * DAY_MS < Date.UTC(1000, 0, 1)) badRequest('日期范围过早，无法计算上期数据');
  } else if (date !== undefined) {
    parseDate(date, today);
    days = 1;
  }
  if (typeof platform !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(platform)) badRequest('平台参数无效');
  if (!['all', 'shipped', 'unshipped', 'paid'].includes(shipping)) badRequest('订单状态参数无效');
  if (typeof selectedCurrency !== 'string' || (selectedCurrency !== 'auto' && !/^[A-Z]{3}$/.test(selectedCurrency))) badRequest('币种参数无效');
  if (!['0', '1', 0, 1].includes(performanceOnly)) badRequest('业绩筛选参数无效');
  return {
    days, endDate: endDate ?? date ?? today,
    platform, shipping, currency: selectedCurrency, performanceOnly: String(performanceOnly) === '1'
  };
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
  const member = b ? teams.resolveMember(text(row.sales_person) || text(row.clerk)) : null;
  const group = b ? member?.group ?? null : text(row.shop_name) || '未设置店铺';
  const platform = b ? 'b2b' : text(row.platform) || 'other';
  // Amazon Unshipped confirms authorization, not capture; its order total isn't actual payment.
  const exactAmount = b ? row.total_amount : platform === 'amazon' && status === 'paid' ? null : row.paid_amount;
  const amount = numeric(exactAmount);
  return {
    source, date: row.stat_date, platform, group, memberName: member?.name,
    groupId: JSON.stringify([source, platform, group]), currency: currency(row.currency),
    amount, refund: !b && status === 'paid' ? null : numeric(row.refund_amount), status,
    region: regionName(row.province, row.country),
    counted: b || Number(row.is_counted) === 1,
    saleEligible: SALE_STATUSES.has(status) && amount !== null && amount >= 0,
    exactAmount
  };
}
function delta(cur, prev) { return prev ? (cur - prev) / prev * 100 : null; }
function totalAmount(rows) { return Number(decimalSum(rows.map(row => row.reportAmount))); }
function summarizeMembers(roster, rows, isMoneyRow) {
  const members = new Map(roster.filter(member => !member.ambiguous).map(member => [member.name, []]));
  for (const row of rows) members.get(row.memberName)?.push(row);
  return [...members].map(([name, orders]) => {
    const moneyRows = orders.filter(isMoneyRow);
    const sales = moneyRows.length ? totalAmount(moneyRows) : null;
    return { name, orders: orders.length, amountOrders: moneyRows.length, sales,
      avgValue: sales === null ? null : sales / moneyRows.length };
  });
}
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
function prepareReport(cRows, bRows, options, snapshot) {
  const teams = salesTeams(snapshot);
  const { days, endDate, platform, performanceOnly } = options;
  const allTime = days === 'all';
  const paidOnly = options.shipping === 'paid';
  const cScoped = cRows.filter(row => paidOnly ? row.status_code === 'paid' && row.cend_paid === 1
    : row.status_code === 'shipped').map(row => normalize(row, 'c'));
  const scopedRows = [...cScoped, ...(paidOnly ? [] : bRows.map(row => normalize(row, 'b', teams)))].filter(row => {
    if (platform !== 'all' && row.platform !== platform) return false;
    if (options.shipping === 'shipped') return row.status === 'shipped' || row.status === 'completed';
    if (options.shipping === 'unshipped') return row.status === 'paid' || row.status === 'pending';
    return true;
  });
  const rows = scopedRows.filter(row => row.group !== null);
  // 全部时间覆盖所有纳入统计的历史；缺少日期的订单只计入汇总。
  let start = null, end = null;
  if (allTime) {
    for (const { date } of rows) {
      if (!date) continue;
      if (!start || date < start) start = date;
      if (!end || date > end) end = date;
    }
  } else {
    start = shiftDate(endDate, 1 - days);
    end = endDate;
  }
  const previousStart = allTime ? null : shiftDate(start, -days);
  const previousEnd = allTime ? null : shiftDate(start, -1);
  const inCurrentPeriod = row => allTime || (row.date >= start && row.date <= end);
  const currentRows = rows.filter(inCurrentPeriod);
  const previousRows = allTime ? [] : rows.filter(row => row.date >= previousStart && row.date <= previousEnd);
  // The all-platform view can explicitly use CNY even in periods without CNY orders.
  const eligible = row => row.saleEligible && (!performanceOnly || row.counted);
  const frequency = new Map();
  for (const row of currentRows) {
    if (row.currency && eligible(row)) frequency.set(row.currency, (frequency.get(row.currency) || 0) + 1);
  }
  const currencies = [...frequency.keys()].sort();
  const selectedCurrency = frequency.has(options.currency) ? options.currency
    : (platform === 'all' && options.currency !== 'auto') || frequency.has('CNY') ? 'CNY'
      : currencies.reduce((best, code) => best === null || frequency.get(code) > frequency.get(best) ? code : best, null);
  const needsRates = Boolean(selectedCurrency) && [currentRows, previousRows].some(period =>
    period.some(row => eligible(row) && row.amount !== 0 && row.currency && row.currency !== selectedCurrency));
  return {
    teams, scopedRows, allTime, start, end, previousStart, previousEnd, inCurrentPeriod,
    currentRows, previousRows, currencies, selectedCurrency, eligible, needsRates
  };
}

function convertPeriod(rows, eligible, selectedCurrency, convert) {
  const missing = new Set(), quotedCurrencies = new Set();
  let missingCurrencyOrders = 0, missingRateOrders = 0;
  for (const row of rows) {
    if (!eligible(row)) continue;
    if (!row.currency) {
      missingCurrencyOrders++;
      continue;
    }
    if (!selectedCurrency) continue;
    row.reportAmount = convert(row.exactAmount, row.currency);
    if (row.reportAmount === null) {
      missingRateOrders++;
      if (row.currency !== selectedCurrency) missing.add(row.currency);
    } else if (row.amount !== 0 && row.currency !== selectedCurrency) {
      quotedCurrencies.add(row.currency);
      quotedCurrencies.add(selectedCurrency);
    }
  }
  const incomplete = missingCurrencyOrders > 0 || missingRateOrders > 0;
  return {
    quotedCurrencies: incomplete ? [] : quotedCurrencies,
    coverage: { incomplete, missingCurrencyOrders, missingRateOrders, missingCurrencies: [...missing].sort() }
  };
}

function summarizeScope(rows, dates, bucket, isMoneyRow) {
  const moneyRows = rows.filter(isMoneyRow);
  const totals = summarize(rows, moneyRows);
  const trendGroups = new Map(dates.map(date => [date, []]));
  const regions = new Map();
  const statuses = STATUS_KEYS.map(key => ({ key, count: 0 }));
  const statusMap = new Map(statuses.map(item => [item.key, item]));
  for (const row of rows) {
    if (row.date) trendGroups.get(bucket(row.date)).push(row);
    statusMap.get(row.status).count++;
    regions.set(row.region, (regions.get(row.region) || 0) + 1);
  }
  const counts = PRICE_LIMITS.map(() => 0);
  for (const row of moneyRows) counts[PRICE_LIMITS.findIndex(limit => Number(row.reportAmount) < limit)]++;
  return {
    totals,
    statuses,
    trend: dates.map(date => {
      const day = trendGroups.get(date);
      return { date, orders: day.length, sales: moneyRows.length ? totalAmount(day.filter(isMoneyRow)) : null };
    }),
    topRegions: [...regions].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6),
    priceBands: PRICE_LABELS.map((label, index) => ({ label, count: counts[index] })),
    coverage: {
      undatedOrders: rows.filter(row => !row.date).length,
      unknownCurrencyOrders: rows.filter(row => !row.currency).length,
      missingRefundOrders: totals.orders - totals.refundKnown
    }
  };
}

function indexRows(rows, key) {
  const indexed = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!indexed.has(value)) indexed.set(value, []);
    indexed.get(value).push(row);
  }
  return indexed;
}

function periodDeltas(totals, previous) {
  return Object.fromEntries(['orders', 'sales', 'aov', 'refundRate'].map(key => [key,
    totals[key] === null || previous[key] === null ? null : delta(totals[key], previous[key])]));
}

function summarizeReport(prepared, metadata, options, fx) {
  const { days, platform, performanceOnly } = options;
  const { teams, scopedRows, allTime, start, end, previousStart, previousEnd, inCurrentPeriod, currentRows, previousRows,
    currencies, selectedCurrency, eligible, needsRates } = prepared;
  const convert = createConverter(fx?.rates, selectedCurrency);
  const currentFx = convertPeriod(currentRows, eligible, selectedCurrency, convert);
  const previousFx = convertPeriod(previousRows, eligible, selectedCurrency, convert);
  const quoteDates = [...new Set([...currentFx.quotedCurrencies, ...previousFx.quotedCurrencies]
    .map(code => fx?.dates?.[code]).filter(Boolean))].sort();
  const isMoneyRow = row => !currentFx.coverage.incomplete && row.reportAmount != null;
  const isPriorMoneyRow = row => !previousFx.coverage.incomplete && row.reportAmount != null;
  // 长期趋势按自然月汇总，短期仍按天补齐空档。
  const monthly = Boolean(start && end > shiftDate(start, 89));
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
  const summarizeDetails = rows => summarizeScope(rows, dates, bucket, isMoneyRow);
  const summarizePrevious = rows => summarize(rows, rows.filter(isPriorMoneyRow));
  const overall = summarizeDetails(currentRows);
  const previous = summarizePrevious(previousRows);
  const deltas = periodDeltas(overall.totals, previous);
  const groups = new Map();
  if (platform === 'b2b' || currentRows.some(row => row.source === 'b')) {
    for (const team of teams.groups) {
      const id = JSON.stringify(['b', 'b2b', team.name]);
      groups.set(id, { id, shopName: team.name, platform: 'b2b', pending: team.pending, roster: team.members, rows: [] });
    }
  }
  for (const row of currentRows) {
    if (!groups.has(row.groupId)) groups.set(row.groupId, { id: row.groupId, shopName: row.group, platform: row.platform, rows: [] });
    groups.get(row.groupId).rows.push(row);
  }
  const previousGroups = indexRows(previousRows, 'groupId');
  const shopStats = [...groups.values()].map(group => {
    const amountRows = group.rows.filter(isMoneyRow);
    const sales = amountRows.length ? totalAmount(amountRows) : null;
    const prior = (previousGroups.get(group.id) || []).filter(isPriorMoneyRow);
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
      trendValues: dates.map(date => countsByDate.get(date) || 0),
      // Only the explicit B2B view needs to expose named member aggregates.
      ...(platform === 'b2b' && group.roster ? { members: summarizeMembers(group.roster, group.rows, isMoneyRow) } : {})
    };
  }).sort((a, b) => (b.sales ?? -1) - (a.sales ?? -1) || b.orders - a.orders || a.id.localeCompare(b.id));
  // Build the selectable B2B scopes from the same filtered orders and exchange rates.
  // Expose only aggregates, never order rows, and only in the authorized B2B report.
  const scopedSummary = (rows, previous) => {
    const summary = summarizeDetails(rows);
    return { ...summary, deltas: periodDeltas(summary.totals, summarizePrevious(previous)) };
  };
  const salesDetails = platform === 'b2b' ? Object.fromEntries(shopStats.map(team => {
    const rows = groups.get(team.id).rows;
    const prior = previousGroups.get(team.id) || [];
    const byMember = indexRows(rows, 'memberName');
    const priorByMember = indexRows(prior, 'memberName');
    return [team.id, {
      summary: scopedSummary(rows, prior),
      members: Object.fromEntries((team.members || []).map(({ name }) => [
        name, scopedSummary(byMember.get(name) || [], priorByMember.get(name) || [])
      ]))
    }];
  })) : null;
  const platforms = [...new Set(metadata.map(row => text(row.platform) || 'other'))].sort();
  return {
    selectedCurrency, performanceOnly, rangeDays: days, trendUnit: monthly ? 'month' : 'day',
    period: { start, end, previousStart, previousEnd },
    exchangeRate: {
      source: needsRates ? fx?.source ?? SOURCE : null,
      status: needsRates ? fx?.status ?? 'unavailable' : 'not_needed',
      quoteDateFrom: quoteDates[0] ?? null,
      quoteDateTo: quoteDates.at(-1) ?? null,
      current: currentFx.coverage,
      previous: previousFx.coverage
    },
    platforms, currencies, ...overall, previous, deltas, shopStats,
    ...(salesDetails ? { salesDetails } : {}),
    coverage: {
      ...overall.coverage,
      cOrders: currentRows.filter(row => row.source === 'c').length,
      bOrders: currentRows.filter(row => row.source === 'b').length,
      unassignedBOrders: scopedRows.filter(row => row.group === null && inCurrentPeriod(row)).length
    }
  };
}

function buildReport(cRows, bRows, metadata, options, snapshot = null, fx = null) {
  return summarizeReport(prepareReport(cRows, bRows, options, snapshot), metadata, options, fx);
}

async function readShopStats(db, options, sources, getRates = readExchangeRates) {
  const allTime = options.days === 'all';
  const bounds = allTime ? [] : [shiftDate(options.endDate, 1 - options.days * 2), shiftDate(options.endDate, 1)];
  const connection = await db.getConnection();
  let cRows = [], bRows = [], cMeta = [], bMeta = [], snapshot = null;
  const paidOnly = options.shipping === 'paid';
  try {
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    if (sources.includes('orders')) {
      [cRows] = await connection.query(`SELECT DATE_FORMAT(order_time, '%Y-%m-%d') stat_date,
        shop_name, platform, currency, paid_amount,
        CASE WHEN JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.source')) = 'tmall-api'
          AND JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.refundKnown')) = 'false' THEN NULL ELSE refund_amount END AS refund_amount,
        status_code, is_counted, province,
        ${paidOnly ? '1 AS cend_paid,' : ''}
        JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.order."国家/地区"')) country
        FROM orders WHERE ${paidOnly ? PAID_SQL : SHIPPED_SQL}${allTime ? '' : ' AND order_time >= ? AND order_time < ?'}`, bounds);
      [cMeta] = await connection.query(`SELECT DISTINCT platform FROM orders`);
    }
    if (sources.includes('b2b_orders')) {
      if (!paidOnly) [bRows] = await connection.query(`SELECT DATE_FORMAT(biz_date, '%Y-%m-%d') stat_date,
        sales_person, clerk, currency, total_amount, refund_amount, status, ship_status, province, country
        FROM b2b_orders ${allTime ? '' : 'WHERE biz_date >= ? AND biz_date < ?'}`, bounds);
      [bMeta] = await connection.query(`SELECT 'b2b' platform FROM b2b_orders LIMIT 1`);
      if (!paidOnly && (options.platform === 'b2b' || (options.platform === 'all' && bRows.length))) {
        snapshot = await readSnapshot(connection);
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const prepared = prepareReport(cRows, bRows, options, snapshot);
  // No network request for single-currency reports. Do not hold a DB connection while refreshing rates.
  const fx = prepared.needsRates ? await getRates() : null;
  return summarizeReport(prepared, [...cMeta, ...bMeta], options, fx);
}

module.exports = { readShopStats, parseOptions, buildReport, shiftDate, bStatus, regionName };
