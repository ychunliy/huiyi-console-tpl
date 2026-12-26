const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const SHOPS_URL = 'https://openapi.jushuitan.com/open/shops/query';
const ORDERS_URL = 'https://openapi.jushuitan.com/open/orders/single/query';
const REFUNDS_URL = 'https://openapi.jushuitan.com/open/refund/single/query';

function loadConfig(env = process.env) {
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value || value.length < 2 || /[\s*•●…＊]/u.test(value)) {
      throw new Error(`缺少或未完整配置 ${name}，未发出请求。`);
    }
    return value;
  };
  return {
    appKey: required('JUSHUITAN_APP_KEY'),
    appSecret: required('JUSHUITAN_APP_SECRET'),
    accessToken: required('JUSHUITAN_ACCESS_TOKEN'),
  };
}

// Same official form signing rules as get-jushuitan-token.ps1.
function signedQueryBody(config, biz, now) {
  const fields = {
    app_key: config.appKey,
    access_token: config.accessToken,
    timestamp: String(Math.floor(now / 1000)),
    version: '2',
    charset: 'UTF-8',
    biz: JSON.stringify(biz),
  };
  const names = Object.keys(fields).sort();
  const sign = createHash('md5')
    .update(config.appSecret + names.map((key) => key + fields[key]).join(''), 'utf8')
    .digest('hex');
  return new URLSearchParams([...names.map((key) => [key, fields[key]]), ['sign', sign]]);
}

function parameterErrorHint(result) {
  // Untrusted API errors can echo real credentials and request data.
  // Inspect bounded text, but emit only known field names and fixed captions.
  const fragments = [];
  function collect(value, depth = 0) {
    if (depth > 3 || fragments.length >= 24) return;
    if (typeof value === 'string') fragments.push(value.slice(0, 2048));
    else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value).slice(0, 12)) {
        collect(key, depth + 1);
        collect(item, depth + 1);
      }
    }
  }
  collect(result.msg);
  collect(result.data);
  const detail = fragments.join(' ');
  const fields = [...new Set(detail.match(/\b(?:page_index|page_size|shop_ids|shop_id|timestamp|charset|version|access_token|app_key|sign|biz|modified_begin|modified_end|date_type|is_get_total)\b/gi)?.map((field) => field.toLowerCase()))];
  return fields.length ? `；返回内容提及字段：${fields.join('、')}` : '；返回内容未指出具体字段';
}

async function queryPage(config, { url, label, biz, fetchImpl, now }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: signedQueryBody(config, biz, now()),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(`聚水潭${label}接口连接失败或超时（未获得响应）。`);
  }
  if (!response.ok) throw new Error(`聚水潭${label}接口 HTTP ${response.status}。`);
  const result = await response.json().catch(() => null);
  const code = String(result?.code ?? '');
  if (code === '110') {
    throw new Error('聚水潭 110：本次运行的公网出口 IP 未通过应用白名单验证。');
  }
  if (code === '140') {
    throw new Error(`聚水潭 140：${label}查询参数未通过校验（第 ${biz.page_index} 页）${parameterErrorHint(result)}。`);
  }
  if (code !== '0') {
    const error = new Error(/^-?[0-9]{1,8}$/.test(code)
      ? `聚水潭${label}接口返回错误码 ${code}。`
      : `聚水潭${label}接口返回格式异常。`);
    error.upstreamCode = code;
    throw error;
  }
  return result.data;
}

function shopIdOf(row) {
  const rawId = row?.shop_id;
  const id = String(rawId ?? '');
  return /^[1-9][0-9]{0,29}$/.test(id)
    && (typeof rawId === 'string' || Number.isSafeInteger(rawId)) ? id : null;
}

async function listShops(config, { fetchImpl = globalThis.fetch, now = Date.now, inspectInvalidIds = false } = {}) {
  const shops = [];
  const seen = new Set();
  let expected;
  for (let page = 1; page <= 200; page++) {
    if (page > 1) await sleep(350);
    const data = await queryPage(config, {
      url: SHOPS_URL, label: '店铺', fetchImpl, now,
      biz: { page_index: page, page_size: 10, shop_ids: [] },
    });
    const count = data?.data_count;
    const rows = data?.datas ?? (count === 0 ? [] : null);
    if (String(data?.page_index) !== String(page) || typeof data?.has_next !== 'boolean'
      || !Array.isArray(rows) || (data.has_next && rows.length === 0)) {
      throw new Error('聚水潭店铺分页结果异常，未确认店铺。');
    }
    if (count != null) {
      if (!Number.isSafeInteger(count) || count < 0 || (expected !== undefined && count !== expected)) {
        throw new Error('聚水潭店铺总数异常或在分页期间变化。');
      }
      expected = count;
    }
    for (const row of rows) {
      if (!inspectInvalidIds) {
        const id = shopIdOf(row);
        if (!id || seen.has(id)) throw new Error('聚水潭返回了缺失、重复或无效的店铺 ID。');
        seen.add(id);
      }
      shops.push(row);
    }
    if (!data.has_next) {
      if (expected !== undefined && shops.length !== expected) {
        throw new Error('聚水潭店铺分页条数与总数不一致。');
      }
      return shops;
    }
  }
  throw new Error('聚水潭店铺查询超出分页限制。');
}

const DAY_MS = 86_400_000;
const beijingDayStart = (now) => Math.floor((now + 8 * 3_600_000) / DAY_MS) * DAY_MS;

function assertFinishedDay(day, now) {
  const dayStart = Date.parse(`${day}T00:00:00.000Z`);
  const today = beijingDayStart(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(dayStart)
    || new Date(dayStart).toISOString().slice(0, 10) !== day
    || dayStart >= today || dayStart < today - 90 * DAY_MS) {
    throw new Error('请指定过去 90 天内已结束的北京时间日期（YYYY-MM-DD）。');
  }
  return dayStart;
}

function recordId(raw) {
  if (typeof raw !== 'string' && !Number.isSafeInteger(raw)) return null;
  return /^[1-9]\d{0,29}$/.test(String(raw)) ? String(raw) : null;
}

function last90Windows(now) {
  return calendarWindows(beijingDayStart(now) - 90 * DAY_MS, beijingDayStart(now) - DAY_MS);
}

function calendarWindows(first, last) {
  const dayString = (time) => new Date(time).toISOString().slice(0, 10);
  const windows = [];
  for (let start = first; start <= last; start += 7 * DAY_MS) {
    windows.push({
      start: dayString(start),
      end: dayString(Math.min(start + 6 * DAY_MS, last)),
    });
  }
  return windows;
}

function rolling90Windows(now) {
  const today = beijingDayStart(now);
  return calendarWindows(today - 89 * DAY_MS, today);
}

async function listOrdersForWindow(config, shopId, start, end, {
  fetchImpl = globalThis.fetch, now = Date.now, delay = sleep, anchorNow = now(), includeToday = false,
  pageDelayMs = 350, retryCode200 = false,
} = {}) {
  const localNow = new Date(anchorNow + 8 * 3_600_000).toISOString();
  const today = beijingDayStart(anchorNow);
  const dayStart = day => includeToday && day === localNow.slice(0, 10) ? today : assertFinishedDay(day, anchorNow);
  const first = dayStart(start);
  const last = dayStart(end);
  const endTime = last === today ? localNow.slice(11, 19) : '23:59:59';
  if (first > last || last - first > 6 * DAY_MS) throw new Error('每段只能查询连续 1 至 7 天的订单。');
  if (!Number.isSafeInteger(shopId) || shopId <= 0) throw new Error('订单查询店铺 ID 无效。');
  const orders = [];
  const seen = new Set();
  let expected;
  const datePattern = /^(\d{4}-\d{2}-\d{2})[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:\+08:00)?$/;
  for (let page = 1; page <= 100; page++) {
    if (page > 1) await delay(pageDelayMs);
    const request = {
      url: ORDERS_URL, label: '订单', fetchImpl, now,
      biz: {
        page_index: page, page_size: 50, shop_id: shopId, date_type: 2, is_get_total: true,
        modified_begin: `${start} 00:00:00`, modified_end: `${end} ${endTime}`,
      },
    };
    let data;
    for (const backoff of [3_000, 9_000, 24_000, 0]) {
      try {
        data = await queryPage(config, request);
        break;
      } catch (error) {
        if (!retryCode200 || error.upstreamCode !== '200' || !backoff) throw error;
        await delay(backoff);
      }
    }
    const total = data?.data_count;
    const rows = data?.orders ?? (total === 0 ? [] : null);
    if (String(data?.page_index) !== String(page) || typeof data?.has_next !== 'boolean'
      || !Number.isSafeInteger(total) || total < 0 || (expected !== undefined && total !== expected)
      || !Array.isArray(rows) || rows.length > 50 || (data.has_next && rows.length === 0)) {
      throw new Error('聚水潭订单分页异常或总数变化，未确认单量。');
    }
    expected = total;
    for (const row of rows) {
      const day = typeof row?.order_date === 'string' ? datePattern.exec(row.order_date)?.[1] : null;
      if (shopIdOf(row) !== String(shopId) || !day || day < start || day > end
        || (day === end && row.order_date.slice(11, 19) > endTime)
        || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
        throw new Error('聚水潭返回订单不在指定店铺或下单日期内，未确认单量。');
      }
      const id = recordId(row.o_id);
      if (!id || seen.has(id)) throw new Error('聚水潭订单内部单号缺失、无效或重复，未确认单量。');
      seen.add(id);
      orders.push(row);
    }
    if (orders.length > expected || (data.has_next && orders.length === expected)) {
      throw new Error('聚水潭订单分页条数与总数不一致，未确认单量。');
    }
    if (!data.has_next) {
      if (orders.length !== expected) throw new Error('聚水潭订单分页条数与总数不一致，未确认单量。');
      return orders;
    }
  }
  throw new Error('聚水潭订单查询超出本次试拉的分页上限。');
}

function listOrdersForDay(config, shopId, day, options) {
  return listOrdersForWindow(config, shopId, day, day, options);
}

// Read a single page for reconciliation, not a complete refund snapshot.
function probeRefundsForDay(config, shopId, day, { fetchImpl = globalThis.fetch, now = Date.now,
  end = day, page = 1, pageSize = 10, asOf = null } = {}) {
  if (!Number.isSafeInteger(shopId) || shopId <= 0) throw new Error('售后查询店铺 ID 无效。');
  if (!Number.isInteger(page) || page < 1 || page > 100 ||
    !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) throw new Error('售后查询分页参数无效。');
  const anchor = now();
  const today = new Date(beijingDayStart(anchor)).toISOString().slice(0, 10);
  const beijingTime = new Date(anchor + 8 * 3_600_000).toISOString().slice(11, 19);
  const partial = asOf !== null;
  if (partial && (day !== today || end !== today ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(asOf) || asOf > beijingTime)) {
    throw new Error('售后首日补查结束时间无效。');
  }
  if (!partial) {
    const first = assertFinishedDay(day, anchor);
    const last = assertFinishedDay(end, anchor);
    if (last < first || last - first > 6 * DAY_MS) throw new Error('售后查询限连续七天。');
  }
  return queryPage(config, {
    url: REFUNDS_URL, label: '退货退款', fetchImpl, now,
    biz: { shop_id: shopId, modified_begin: day + ' 00:00:00', modified_end: end + ' ' + (asOf ?? '23:59:59'),
      page_index: page, page_size: pageSize, is_get_total: true },
  });
}

module.exports = { loadConfig, listShops, shopIdOf, listOrdersForDay, listOrdersForWindow, last90Windows, rolling90Windows, recordId, probeRefundsForDay };
