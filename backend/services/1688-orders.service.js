const { createHash } = require('node:crypto');
const { window90 } = require('./lingxing-orders.service');

const SHOP = '硕为科技 1688';
const SOURCE = '1688-api';
const PAGE_SIZE = 50;
const SYNC_STATUSES = ['waitsellersend', 'waitbuyerreceive', 'send_goods_but_not_fund', 'confirm_goods_but_not_fund', 'success'];
const EXCLUDED_STATUSES = ['waitbuyerpay', 'cancel'];
const states = new Map([
  ['waitbuyerpay', ['等待买家付款', 'pending']],
  ['waitsellersend', ['等待卖家发货', 'paid']],
  ['waitbuyerreceive', ['等待买家确认收货', 'shipped']],
  ['send_goods_but_not_fund', ['已发货未到账', 'shipped']],
  ['confirm_goods_but_not_fund', ['已确认收货未到账', 'completed']],
  ['success', ['交易成功', 'completed']],
  ['cancel', ['交易关闭', 'cancelled']],
]);

function check(ok, reason) {
  if (!ok) throw new Error(`1688：${reason}`);
}

function time(value) {
  if (!value) return null;
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\d{3}\+0800$/.exec(value);
  check(match, '时间格式或时区异常');
  const [, y, m, d, h, min, s] = match;
  const stamp = `${y}-${m}-${d}T${h}:${min}:${s}`;
  const ms = Date.parse(stamp + 'Z');
  check(Number.isFinite(ms) && new Date(ms).toISOString().startsWith(stamp), '日期无效');
  return stamp.replace('T', ' ');
}

function cents(yuan) {
  check(/^\d+(?:\.\d{1,2}0*)?$/.test(String(yuan)) && Number(yuan) < 1e10, '金额异常');
  return Math.round(Number(yuan) * 100);
}

function money(fen) {
  check(Number.isSafeInteger(fen) && Math.abs(fen) < 1e12, '分值异常');
  return (fen / 100).toFixed(2);
}

function normalize(record, range) {
  const base = record?.baseInfo;
  const no = base?.idOfStr;
  check(typeof no === 'string' && /^[1-9]\d{0,63}$/.test(no) && (base.id == null || String(base.id) === no), '订单号缺失或精度异常');
  const orderTime = time(base.createTime);
  check(orderTime && orderTime >= range.start && orderTime < range.until, '下单时间超出近90天');
  check(typeof base.status === 'string' && base.status.length > 0 && base.status.length <= 64, '订单状态异常');
  const [status, code] = states.get(base.status) || [base.status, 'other'];
  check(Array.isArray(record.productItems) && record.productItems.length, '商品明细缺失');
  let count = 0;
  const items = record.productItems.map(item => {
    check(/^\d+$/.test(String(item?.quantity)) && Number(item.quantity) > 0, '商品数量异常');
    count += Number(item.quantity);
    return { 商品标题: item.name, 子订单号: item.subItemIDString || item.subItemID, 单价: item.price,
      数量: item.quantity, 行金额: item.itemAmount, 行退款: item.refund };
  });
  check(count <= 2147483647, '商品总数异常');
  // 订单总额、运费、退款及分期金额单位为元，discount 和 refundPayment 单位为分。
  const total = money(cents(base.totalAmount));
  const refund = cents(base.refund ?? 0);
  check(base.refundPayment == null || Number(base.refundPayment) === refund, '退款金额不一致');
  const payTime = time(base.payTime);
  check(Array.isArray(record.tradeTerms), '付款信息缺失');
  let paid = 0, confirmed = false;
  for (const term of record.tradeTerms) {
    if (term.payStatusDesc === '未付款') continue;
    check(['已付款', '全额退款', '部分退款'].includes(term.payStatusDesc), '付款状态待核对');
    paid += cents(term.phasAmount);
    confirmed = true;
  }
  check(!payTime || confirmed, '缺少实付金额');
  const fulfillTime = time(base.allDeliveredTime);
  return {
    platform: 'alibaba1688', shop_name: SHOP, order_no: no, online_order_no: no, order_time: orderTime,
    pay_time: payTime, fulfill_time: fulfillTime, province: record.nativeLogistics?.province || null,
    item_count: count, item_kind_count: items.length, currency: 'CNY', total_amount: total,
    paid_amount: money(paid), freight_amount: money(cents(base.shippingFee ?? 0)),
    discount_amount: money(Number(base.discount ?? 0)), refund_amount: money(refund),
    order_status: status, status_code: code, is_counted: Number(confirmed && ['paid','shipped','completed'].includes(code)),
    sync_date: range.end,
    raw_data: JSON.stringify({ source: SOURCE, sellerKey: sellerKey(base), order: {
      订单号: no, 下单时间: orderTime, 付款时间: payTime, 发货时间: fulfillTime, 订单状态: status, 原始状态: base.status,
      订单总额: total, 实付金额: money(paid), 订单退款: money(refund), 退款状态: base.refundStatus,
    }, items }),
  };
}

function sellerKey(base) {
  check(typeof base?.sellerLoginId === 'string' && base.sellerLoginId.trim(), '缺少卖家标识');
  return createHash('sha256').update(base.sellerLoginId).digest('hex');
}

async function download(read, range = window90()) {
  return downloadOrders(read, range, false);
}

async function downloadForSync(read, range = window90()) {
  const batch = await downloadOrders(read, range, true);
  return { ...batch, statusFiltered: true };
}

async function downloadOrders(read, range, statusFiltered) {
  const rows = [], seen = new Set();
  let seller, total, fetched = 0;
  const dates = { createStartTime: range.start.replaceAll('-', '') + '000000000+0800',
    createEndTime: range.end.replaceAll('-', '') + '235959999+0800' };
  for (let page = 1; total === undefined || fetched < total; page++) {
    const response = await read({ ...dates, page, pageSize: PAGE_SIZE });
    const size = Number(response?.totalRecord);
    check(response?.success === true && response.totalRecord != null && response.totalRecord !== '' &&
      Number.isSafeInteger(size) && size >= 0, '缺少有效订单总数，停止替换');
    total ??= size;
    check(size === total && Array.isArray(response.result) && response.result.length === Math.min(PAGE_SIZE, total - fetched),
      '分页不完整或总数变动');
    for (const record of response.result) {
      const key = sellerKey(record?.baseInfo);
      seller ??= key;
      check(seller === key, '返回多个卖家的订单');
      const row = normalize(record, range);
      check(!seen.has(row.order_no), '重复订单');
      seen.add(row.order_no);
      if (!statusFiltered || SYNC_STATUSES.includes(record.baseInfo.status)) rows.push(row);
    }
    fetched += response.result.length;
  }
  check(rows.length > 0, '订单为空，停止替换');
  return { range, rows, seller, total: rows.length };
}

const sourceSql = "JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source'))";
const sellerSql = "JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.sellerKey'))";
const scope = `platform='alibaba1688' AND shop_name=? AND ${sourceSql}=? AND ${sellerSql}=?`;

async function replaceSnapshot(db, { range, rows, seller, total, statusFiltered = false }, apply = false, beforeWrite) {
  const today = window90();
  check(['start','end','until'].every(k => today[k] === range[k]), '日期已变化，请重新拉取');
  check(total > 0 && rows.length === total && /^[a-f0-9]{64}$/.test(seller), '批次不完整');
  const fresh = new Map();
  for (const row of rows) {
    const raw = JSON.parse(row.raw_data);
    check(!statusFiltered || SYNC_STATUSES.includes(raw.order?.原始状态), '待导入订单不属于此次同步的状态范围');
    check(row.platform === 'alibaba1688' && row.shop_name === SHOP && raw.source === SOURCE && raw.sellerKey === seller &&
      row.order_time >= range.start && row.order_time < range.until && !fresh.has(row.order_no), '待导入订单范围异常');
    fresh.set(row.order_no, { id: null, created_at: new Date(), logistics_no: null, logistics_company: null, ...row });
  }
  const [[table]] = await db.query("SELECT ENGINE FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders'");
  check(table?.ENGINE === 'InnoDB', '订单表不支持安全回滚');
  const [[lock]] = await db.query("SELECT GET_LOCK('huiyi_1688_orders', 5) AS acquired");
  check(Number(lock.acquired) === 1, '已有同步正在执行');
  try {
    await db.beginTransaction();
    const [existing] = await db.query(`SELECT id,order_no,shop_name,order_time,created_at,logistics_no,logistics_company,
      JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.order."原始状态"')) AS previousStatus,
      ${sourceSql} AS source, ${sellerSql} AS sellerKey FROM orders WHERE platform='alibaba1688' FOR UPDATE`);
    let previous = 0, manual = 0, expired = 0, excluded = 0;
    const missingByStatus = new Map();
    for (const old of existing) {
      const next = fresh.get(old.order_no);
      if (next) check(old.shop_name === SHOP && old.order_time === next.order_time, '订单号与其他店铺或下单时间冲突');
      if (old.source !== SOURCE || old.shop_name !== SHOP) {
        if (next) {
          check(old.source === 'alibaba1688', '订单号与未知来源冲突');
          fresh.delete(old.order_no);
          manual++;
        }
        continue;
      }
      check(old.sellerKey === seller, '授权店铺与上次不一致');
      previous++;
      if (!next) {
        if (old.order_time && old.order_time < range.start) expired++;
        else {
          if (statusFiltered && old.order_time >= range.start && old.order_time < range.until &&
            EXCLUDED_STATUSES.includes(old.previousStatus)) excluded++;
          else {
            const status = /^[a-z_]{1,40}$/.test(old.previousStatus || '') ? old.previousStatus : 'unknown';
            missingByStatus.set(status, (missingByStatus.get(status) || 0) + 1);
          }
        }
        continue;
      }
      next.id = old.id;
      next.created_at = old.created_at;
      next.logistics_no = old.logistics_no;
      next.logistics_company = old.logistics_company;
    }
    check(!missingByStatus.size, `近90天已有接口订单未返回（${[...missingByStatus].map(([status, count]) => `${status}=${count}`).join('，')}）`);
    // 首次绑定本机店铺时，使用原 CSV 的订单号和下单时间交叉验证。
    check(previous || manual, '无法匹配本店历史订单，请先核实授权店铺');
    const report = { start: range.start, end: range.end, total, manual, api: fresh.size,
      added: fresh.size - previous + expired + excluded, expired, ...(statusFiltered ? { excluded } : {}), applied: apply };
    if (!apply) { await db.rollback(); return report; }
    const params = [SHOP, SOURCE, seller];
    if (beforeWrite) await beforeWrite(report, scope, params);
    const [removed] = await db.query(`DELETE FROM orders WHERE ${scope}`, params);
    check(removed.affectedRows === previous, '待替换数量变化');
    const pending = [...fresh.values()];
    for (let i = 0; i < pending.length; i += 100) {
      const batch = pending.slice(i, i + 100);
      const columns = Object.keys(batch[0]);
      const [result] = await db.query('INSERT INTO orders (??) VALUES ?', [columns, batch.map(row => columns.map(k => row[k]))]);
      check(result.affectedRows === batch.length && !result.warningStatus, '订单写入不完整');
    }
    const [after] = await db.query(`SELECT order_no,order_time FROM orders WHERE ${scope}`, params);
    check(after.length === fresh.size && after.every(r => fresh.get(r.order_no)?.order_time === r.order_time), '写入后核对失败');
    await db.commit();
    return report;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    await db.query("SELECT RELEASE_LOCK('huiyi_1688_orders')").catch(() => {});
  }
}

module.exports = { download, downloadForSync, replaceSnapshot };
