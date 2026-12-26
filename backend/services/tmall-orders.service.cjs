const { createHmac } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { window90 } = require('./lingxing-orders.service');

const gateway = 'https://eco.taobao.com/router/rest';
const listMethod = 'taobao.trades.simple.sold.get';
const pageSize = 100;
const dayMs = 86_400_000;
const states = new Map([
  ['WAIT_SELLER_SEND_GOODS', 'paid'],
  ['WAIT_BUYER_CONFIRM_GOODS', 'shipped'],
]);
const tradeTypes = [
  'fixed', 'auction', 'guarantee_trade', 'auto_delivery', 'ec', 'cod', 'step', 'independent_simple_trade',
  'independent_shop_trade', 'game_equipment', 'shopex_trade', 'netcn_trade', 'external_trade',
  'instant_trade', 'b2c_cod', 'hotel_trade', 'super_market_trade', 'super_market_cod_trade',
  'taohua', 'waimai', 'o2o_offlinetrade', 'nopaid', 'eticket', 'tmall_i18n', 'insurance_plus',
  'finance', 'pre_auth_type', 'lazada',
].join(',');

function check(condition, message) {
  if (!condition) throw new Error(`天猫：${message}`);
}

function loadConfig(env = process.env) {
  const names = ['TMALL_APP_KEY', 'TMALL_APP_SECRET', 'TMALL_SESSION', 'TMALL_SELLER_NICK'];
  const values = names.map(name => {
    const value = env[name]?.trim();
    check(value && !/\s/.test(value), `缺少或未完整配置 ${name}`);
    return value;
  });
  const [appKey, appSecret, session, seller] = values;
  return { appKey, appSecret, session, seller };
}

const formatTime = now => new Date(now).toISOString().slice(0, 19).replace('T', ' ');
const beijingTime = now => formatTime(now + 8 * 3_600_000);

function createClient(config, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  return async (method, parameters) => {
    const params = {
      ...parameters, app_key: config.appKey, method, session: config.session, format: 'json',
      timestamp: beijingTime(now()), v: '2.0', sign_method: 'hmac',
    };
    const payload = Object.keys(params).sort().map(key => key + params[key]).join('');
    params.sign = createHmac('md5', config.appSecret).update(payload, 'utf8').digest('hex').toUpperCase();
    let response;
    try {
      response = await fetchImpl(gateway, {
        method: 'POST', body: new URLSearchParams(params), redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error('天猫接口连接失败或超时。');
    }
    check(response.ok, `接口 HTTP ${response.status}`);
    const data = await response.text();
    let envelope;
    try {
      // Some TOP responses encode long transaction IDs as JSON numbers. Keep those IDs exact.
      envelope = JSON.parse(data.replace(/("(?:[^"\\]|\\.)*")\s*:\s*(\d{16,})(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
        (part, key, value) => key ? `${key}:"${value}"` : part));
    } catch {
      throw new Error('天猫接口返回的 JSON 无法解析。');
    }
    const error = envelope?.error_response;
    if (error) {
      const code = [error.code, error.sub_code].filter(v => /^[\w.-]{1,48}$/.test(String(v ?? ''))).join('/');
      throw new Error(`天猫接口 ${method} 拒绝请求${code ? `（${code}）` : ''}。`);
    }
    const result = envelope?.[method.slice('taobao.'.length).replaceAll('.', '_') + '_response'];
    check(result && typeof result === 'object', `接口 ${method} 返回格式异常`);
    return result;
  };
}

function windows90(now) {
  const range = window90(now);
  const last = Math.floor(now / 1000) * 1000 + 8 * 3_600_000;
  const windows = [];
  for (let from = Date.parse(range.start); from <= last; from += 7 * dayMs) {
    const to = Math.min(from + 7 * dayMs - 1000, last);
    windows.push({ start: formatTime(from), end: formatTime(to) });
  }
  return { range, windows };
}

function amountCents(value) {
  const text = String(value ?? '');
  check(/^\d{1,10}(?:\.\d{1,2})?$/.test(text), '实付金额缺失或格式异常');
  const [units, fraction = ''] = text.split('.');
  return Number(units) * 100 + Number(fraction.padEnd(2, '0'));
}

const money = cents => (cents / 100).toFixed(2);
const optionalMoney = value => value == null || value === '' ? null : money(amountCents(value));
const optionalTime = value => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) && !value.startsWith('0000-') ? value : null;

function normalize(trade, seller, status, window) {
  const id = String(trade?.tid ?? '');
  check(/^[1-9]\d{0,63}$/.test(id) && (typeof trade.tid === 'string' || Number.isSafeInteger(trade.tid)), '平台订单号无效');
  check(trade.status === status && typeof trade.seller_nick === 'string' &&
    trade.seller_nick.trim().toLowerCase() === seller.toLowerCase(), '返回订单的状态或卖家与查询条件不符');
  const created = trade.created;
  check(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(created) && created >= window.start && created <= window.end,
    '返回订单超出所查下单时间');
  const items = trade.orders?.order?.map(item => {
    const quantity = Number(item.num);
    check(Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 2147483647, '商品数量格式异常');
    return { 商品标题: item.title, 商家编码: item.outer_sku_id || item.outer_iid, 数量: quantity };
  }) ?? [];
  const quantity = items.length ? items.reduce((sum, item) => sum + item.数量, 0) : Number(trade.num || 0);
  check(Number.isSafeInteger(quantity) && quantity >= 0 && quantity <= 2147483647, '商品总数格式异常');
  return {
    id, status: states.get(status), created, paidCents: amountCents(trade.payment),
    payTime: optionalTime(trade.pay_time), fulfillTime: optionalTime(trade.consign_time),
    freight: optionalMoney(trade.post_fee), quantity, items,
    logisticsNo: singleValue(trade.orders?.order, 'invoice_no', 128),
    logisticsCompany: singleValue(trade.orders?.order, 'logistics_company', 64),
  };
}

function singleValue(items = [], key, maxLength) {
  const values = new Set(items.map(item => item[key]).filter(value => typeof value === 'string' && value.length <= maxLength && value.trim()));
  return values.size === 1 ? [...values][0] : null;
}

async function readSnapshot(config, { now = Date.now(), query = createClient(config), delay = sleep } = {}) {
  const { range, windows } = windows90(now);
  const seller = await query('taobao.user.seller.get', { fields: 'nick' });
  check(typeof seller.user?.nick === 'string' && seller.user.nick.trim().toLowerCase() === config.seller.toLowerCase(),
    '当前授权卖家与配置的店铺账号不符');
  const orders = new Map();
  for (const window of windows) {
    for (const status of states.keys()) {
      let expected;
      let received = 0;
      for (let page = 1; expected === undefined || received < expected; page++) {
        try {
          await delay(250);
          const result = await query(listMethod, {
            fields: 'tid,created,status,payment,seller_nick,pay_time,consign_time,post_fee,num,orders',
            start_created: window.start, end_created: window.end,
            type: tradeTypes, status, page_no: page, page_size: pageSize, use_has_next: 'false',
          });
          const total = result.total_results;
          const trades = result.trades?.trade ?? (total === 0 ? [] : null);
          check(Number.isSafeInteger(total) && total >= 0 && (expected === undefined || expected === total) &&
            Array.isArray(trades) && trades.length === Math.min(total - received, pageSize) &&
            (result.has_next === undefined || result.has_next === (received + trades.length < total)),
          '分页不完整或总数在查询时变化');
          expected = total;
          for (const trade of trades) {
            const row = normalize(trade, config.seller, status, window);
            check(!orders.has(row.id), '订单跨页重复或在查询时变更状态，请重试');
            orders.set(row.id, row);
          }
          received += trades.length;
        } catch (error) {
          throw new Error(`${window.start.slice(0, 10)} 至 ${window.end.slice(0, 10)}，${status} 第 ${page} 页查询失败。${error.message}`);
        }
      }
    }
  }
  return { range, asOf: windows.at(-1).end, orders };
}

module.exports = { amountCents, createClient, loadConfig, money, readSnapshot, windows90 };
