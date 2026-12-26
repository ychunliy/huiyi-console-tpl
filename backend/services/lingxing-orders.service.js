const { createHash } = require('node:crypto');
const { statusCode: shopifyStatus } = require('./lingxing-excel.service');
const DAY = 86400000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const platforms = ['amazon', 'shopify'];

function window90(now = Date.now()) {
  const today = Date.parse(date(now + 8 * 3600000));
  return { start: date(today - 89 * DAY), end: date(today), until: date(today + DAY) };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function time(value) {
  if (!value || String(value).startsWith('0000-00-00')) return null;
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  check(match && Number.isFinite(Date.parse(`${match[1]}T${match[2]}Z`)), '领星时间格式异常');
  return `${match[1]} ${match[2]}`;
}

function money(value, { signed = false } = {}) {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  check(/^-?\d+(?:\.\d{1,2}0*)?$/.test(raw) && (signed || !raw.startsWith('-')) && Math.abs(Number(raw)) < 1e10, '领星金额格式异常');
  return Number(raw).toFixed(2);
}

// 领星亚马逊退款是负向流水，店铺统计按正的退款金额计数。原始符号仍保存在 raw_data。
function refundAmount(value) {
  if (value == null || value === '') return null;
  return money(String(value).trim().replace(/^-(?=\d)/, ''));
}

function isFullyShipped(platform, order) {
  if (platform === 'amazon') return order?.order_status === 'Shipped';
  return String(order?.platformCode) === '10002' &&
    /^(fulfilled|已发货|已全部发货|全部发货)$/i.test(order.deliveryStatusName?.trim() || '');
}

// 与订单中心的“已付款”筛选一致。Amazon Unshipped 表示支付已授权，实付仍留空。
function isPaidAwaitingShipment(platform, order) {
  if (platform === 'amazon') return order?.order_status === 'Unshipped';
  return String(order?.platformCode) === '10002' && order.stdOrderStatusName !== '已取消' &&
    order.paymentStatusName?.trim().toLowerCase() === 'paid' &&
    order.deliveryStatusName?.trim().toLowerCase() === 'unfulfilled';
}

function inDailyScope(platform, order, status) {
  return (status === 'shipped' && isFullyShipped(platform, order)) ||
    (status === 'paid' && isPaidAwaitingShipment(platform, order));
}

function normalize(platform, row, range) {
  const amazon = platform === 'amazon';
  const order = amazon ? row : row.order;
  check(order && (amazon || String(order.platformCode) === '10002'), '领星返回了非目标平台的数据');
  const shop = amazon ? order.seller_name : order.storeName;
  const number = amazon ? order.amazon_order_id : order.platformOrderName || order.platformOrderNo;
  const unique = amazon ? number : order.platformOrderNo;
  check(typeof shop === 'string' && shop.trim() && typeof number === 'string' && number.trim() &&
    typeof unique === 'string' && unique.trim(), `${platform} 缺少店铺或订单号`);
  // 亚马逊不同店铺可能具有相同单号。内部键固定带店铺 ID，线上单号保留原值用于展示、搜索。
  if (amazon) check(/^[1-9]\d*$/.test(String(order.sid)), '亚马逊缺少店铺 ID');
  const internalNo = amazon ? `${number.trim()}@${order.sid}` : number.trim();
  check(internalNo.length <= 64, '领星订单号过长');
  const items = amazon ? row.item_list : row.itemList;
  check(Array.isArray(items) && items.length, `${platform} 商品明细缺失`);
  let quantity = 0;
  for (const item of items) {
    const q = amazon ? item.quantity_ordered : item.quantity;
    check(/^\d+$/.test(String(q)), '领星商品数量异常');
    quantity += Number(q);
  }
  const orderTime = time(amazon ? order.purchase_date_local : order.purchaseTime);
  check(orderTime && orderTime >= range.start && orderTime < range.until, `${platform} 订单时间超出请求范围`);
  const shopifyState = [order.paymentStatusName, order.deliveryStatusName].filter(Boolean).join('/');
  const status = amazon ? order.order_status : order.orderStatusName || shopifyState;
  check(typeof status === 'string' && status.trim(), `${platform} 缺少订单状态`);
  const mapped = amazon ? ({ Pending: 'pending', Unshipped: 'paid', PartiallyShipped: 'other', Shipped: 'shipped',
    Canceled: 'cancelled', Cancelled: 'cancelled' }[status] || 'other')
    : order.stdOrderStatusName === '已取消' ? 'cancelled'
    : shopifyStatus(`${status}/${shopifyState}${isFullyShipped(platform, order) ? '/fulfilled' : ''}`
      .toLowerCase().replaceAll('partial fulfilled', 'partial'));
  const payment = row.transaction?.realPayAmount;
  // Shopify 实付可能因折扣或退款为负。保留原符号，不转成销售额或推算退款额。
  check(amazon || payment?.permit !== false, 'Shopify 实付金额无读取权限');
  const amount = money(amazon ? order.order_total_amount : payment?.value, { signed: !amazon });
  // 亚马逊取消单可能保留商品行，但订购件数和订单金额都已归零。
  const zeroCancelled = mapped === 'cancelled' && (amazon
    ? !Number(amount) && items.every(item => Number(item.quantity_shipped ?? 0) === 0)
    : order.stdOrderStatusName === '已取消');
  check((quantity > 0 || zeroCancelled) && quantity <= 2147483647, '领星商品总数异常');
  const currency = (amazon ? order.order_total_currency_code : payment?.currency) || null;
  check((amount !== null || ['pending', 'cancelled'].includes(mapped)) &&
    (!Number(amount) || /^[A-Z]{3}$/.test(currency)), `${platform} 金额或币种缺失`);
  const { item_list, ...header } = order;
  const address = row.address || {};
  return {
    platform, shop_name: shop.trim(), order_no: internalNo, online_order_no: unique.trim(), order_time: orderTime,
    pay_time: time(amazon ? order.posted_date : order.paymentTime),
    fulfill_time: time(amazon ? order.shipment_date_local : order.deliveryTime),
    buyer_name: address.recipientName || order.buyerName || null, buyer_account: order.buyerEmail || null,
    province: address.recipientStateOrRegion || null, item_count: quantity, item_kind_count: items.length,
    currency, total_amount: amount, paid_amount: amazon && ['pending', 'cancelled', 'paid'].includes(mapped) ? null : amount,
    refund_amount: amazon ? refundAmount(order.refund_amount) : null,
    freight_amount: !amazon && row.transaction?.shippingFee?.currency === currency ? money(row.transaction?.shippingFee?.value) : null,
    discount_amount: !amazon && row.transaction?.productDiscount?.currency === currency ? money(row.transaction?.productDiscount?.value, { signed: true }) : null,
    order_status: status, status_code: mapped, logistics_no: order.tracking_number || null,
    // 备注列上限为 512 个字符；完整留言保存在下方原始订单中。
    remark: order.buyerMessage ? Array.from(order.buyerMessage).slice(0, 512).join('') : null, sync_date: range.end,
    raw_data: JSON.stringify({ source: 'lingxing-api', order: { ...header, '国家/地区': address.recipientCountry },
      items, transaction: row.transaction, packages: row.packages, erpInfo: row.erpInfo }),
  };
}

// 销售订单的 realPayAmount 可能按店铺币种返回。订单管理的 payment_info 提供买家支付原币。
// 拆单会重复返回整笔付款，补发单也可能同名，因此必须同时匹配店铺和平台唯一编号。
async function loadShopifyPayments(read, rows) {
  for (let start = 0; start < rows.length; start += 50) {
    const batch = rows.slice(start, start + 50);
    const matches = new Map();
    for (const row of batch) {
      const { order } = JSON.parse(row.raw_data);
      check(order.uniqueOrderNo?.startsWith(`${order.storeId}#`) && !matches.has(order.uniqueOrderNo),
        'Shopify 支付关联编号异常');
      matches.set(order.uniqueOrderNo, { row, found: false, currencies: new Set(), amounts: new Set() });
    }
    let offset = 0, total;
    do {
      const { data } = await read('payments', {
        offset, length: 100, platform_code: ['10002'], platform_order_names: batch.map(row => row.order_no),
      });
      total ??= Number(data?.total);
      check(Array.isArray(data?.list) && Number.isSafeInteger(total) && total === Number(data.total) &&
        offset + data.list.length <= total && (data.list.length || !total), 'Shopify 支付分页不完整或总数变动');
      for (const entry of data.list) {
        if (Number(entry.is_delete)) continue;
        for (const info of entry.platform_info || []) {
          const match = matches.get(`${entry.store_id}#${info.platform_order_no}`);
          if (!match || String(info.platform_code) !== '10002' || info.platform_order_name !== match.row.order_no) continue;
          match.found = true;
          for (const payment of entry.payment_info || []) {
            if (String(payment.platform_order_no) !== String(info.platform_order_no)) continue;
            check(/^[A-Z]{3}$/.test(payment.currency), 'Shopify 支付币种异常');
            match.currencies.add(payment.currency);
            if (payment.currency !== match.row.currency) {
              const amount = money(payment.payment_amount);
              check(amount !== null, 'Shopify 支付原币金额缺失');
              match.amounts.add(amount);
            }
          }
        }
      }
      offset += data.list.length;
    } while (offset < total);
    for (const { row, found, currencies, amounts } of matches.values()) {
      check(found && (currencies.size || Number(row.paid_amount) <= 0), 'Shopify 支付记录缺失');
      check(currencies.size <= 1 && amounts.size <= 1, 'Shopify 支付原币冲突');
      // 同币种沿用销售订单的退款后金额。跨币种仅采用明确的原币付款，保留店铺币种的完整交易明细。
      if (!amounts.size) continue;
      const raw = JSON.parse(row.raw_data);
      const [currency] = currencies;
      const [amount] = amounts;
      check(raw.order.paymentStatusName === 'Paid' && Number(row.paid_amount) > 0 && Number(amount) > 0,
        'Shopify 支付原币退款或调整待核对');
      raw.originalPayment = { currency, amount };
      row.raw_data = JSON.stringify(raw);
      row.currency = currency;
      row.total_amount = row.paid_amount = amount;
      row.freight_amount = row.discount_amount = null;
    }
  }
}

async function download(read, range = window90(), { shippedOnly = false, daily = false } = {}) {
  const rows = [], keys = new Set(), ids = new Set();
  for (const platform of platforms) {
    const amazon = platform === 'amazon';
    const before = rows.length;
    // 按订购日分段，沿用领星 Excel 的店铺当地钟点。亚马逊右开，Shopify 右闭。
    for (let start = range.start; start < range.until;) {
      const until = date(Math.min(Date.parse(start) + 7 * DAY, Date.parse(range.until)));
      const slice = { start, until, end: range.end };
      let offset = 0, total, page = 1;
      do {
        const body = amazon ? {
          date_type: 1, start_date: start, end_date: until, offset, length: 2000, sort_desc_by_date_type: 2,
          ...(daily ? { order_status: ['Shipped', 'Unshipped'] } : shippedOnly ? { order_status: ['Shipped'] } : {}),
        } : {
          dateType: 1, startDate: `${start} 00:00:00`, endDate: `${date(Date.parse(until) - DAY)} 23:59:59`,
          platformCodeList: ['10002'], pageNum: page, pageSize: 100, sortField: 'purchaseTime', sortType: 'asc',
        };
        const result = await read(platform, body);
        const list = amazon ? result.data : result.data?.list;
        const count = amazon ? result.total : result.data?.total;
        check(Array.isArray(list) && /^\d+$/.test(String(count)) && Number.isSafeInteger(Number(count)), `${platform} 缺少分页数据`);
        total ??= Number(count);
        check(total === Number(count) && offset + list.length <= total && (list.length || total === 0) &&
          (amazon || result.data.current == null || Number(result.data.current) === page), `${platform} 分页不完整或总数变动`);
        for (const entry of list) {
          const header = amazon ? entry : entry.order;
          if (daily && !isFullyShipped(platform, header) && !isPaidAwaitingShipment(platform, header)) continue;
          if (shippedOnly && !isFullyShipped(platform, header)) continue;
          const order = normalize(platform, entry, slice);
          if (daily && !inDailyScope(platform, header, order.status_code)) continue;
          const key = `${platform}:${order.order_no.toLowerCase()}`;
          const id = amazon ? key : `${platform}:${order.online_order_no}`;
          check(!keys.has(key) && !ids.has(id), `${platform} 重复订单或跨店订单号冲突`);
          keys.add(key); ids.add(id); rows.push(order);
        }
        offset += list.length;
        page++;
      } while (offset < total);
      start = until;
    }
    check(rows.length > before, `${platform} 全部为空，停止替换`);
  }
  if (daily || shippedOnly) await loadShopifyPayments(read, rows.filter(row => row.platform === 'shopify'));
  return { range, rows };
}


// 仅替换领星来源的两个平台。原 CSV、其他平台和 B 端均不在删除范围内。
const sourceScope = `platform IN ('amazon','shopify') AND JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source')) IN ('lingxing-api','lingxing-excel')`;
const keyOf = row => `${row.platform}:${row.order_no.toLowerCase()}`;
const shopKey = row => row.shop_name.trim().toLowerCase().replace(/^gr shopify 独立站$/, 'grxplore');

const verifiedFields = ['shop_name', 'order_no', 'online_order_no', 'order_time', 'pay_time', 'fulfill_time',
  'order_status', 'status_code', 'item_count', 'item_kind_count', 'currency', 'total_amount', 'paid_amount',
  'freight_amount', 'discount_amount', 'sync_date'];

function verifyRows(stored, fresh) {
  const remaining = new Map(fresh);
  for (const actual of stored) {
    const key = keyOf(actual);
    const expected = remaining.get(key);
    check(expected && verifiedFields.every(field => actual[field] === expected[field]) &&
      Number(actual.refund_amount ?? 0) === Number(expected.refund_amount ?? 0), '导入后订单核对失败');
    remaining.delete(key);
  }
  check(!remaining.size, '导入后订单核对失败');
}

async function replaceSnapshot(db, { range, rows }, apply = false, { recentOnly = false, verify = false } = {}) {
  check(JSON.stringify(range) === JSON.stringify(window90()), '批次日期不符，请重新拉取');
  const scope = recentOnly ? `${sourceScope} AND order_time >= ? AND order_time < ?` : sourceScope;
  const scopeParams = recentOnly ? [range.start, range.until] : [];
  const counts = { amazon: 0, shopify: 0 };
  const fresh = new Map();
  for (const row of rows) {
    const raw = JSON.parse(row.raw_data);
    check(platforms.includes(row.platform) && !fresh.has(keyOf(row)) && row.order_time >= range.start &&
      row.order_time < range.until && raw.source === 'lingxing-api' &&
      (!recentOnly || inDailyScope(row.platform, raw.order, row.status_code)), '待导入记录不符合范围');
    fresh.set(keyOf(row), row);
    counts[row.platform]++;
  }
  check(counts.amazon && counts.shopify, '订单为空，停止替换');
  const [[table]] = await db.query("SELECT ENGINE FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders'");
  check(table?.ENGINE === 'InnoDB', '订单表不支持安全回滚');
  const [[lock]] = await db.query("SELECT GET_LOCK('huiyi_lingxing_excel', 5) AS acquired");
  check(Number(lock.acquired) === 1, '另一个领星导入正在运行');
  try {
    await db.beginTransaction();
    const [existing] = await db.query(`SELECT id,platform,${verifiedFields.join(',')},
      is_counted,refund_amount,logistics_no,logistics_company,created_at,
      JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source')) AS source,
      JSON_EXTRACT(raw_data,'$.excelFinancials') AS excelFinancials
      FROM orders WHERE ${scope} FOR UPDATE`, scopeParams);
    // 正式批次包括已发货和已付款待发货订单。批次以外的订单保留，批次内已转为发货的旧单沿用原记录 ID。
    const old = recentOnly ? existing.filter(row => fresh.has(keyOf(row))) : existing;
    const shops = new Set(rows.map(row => `${row.platform}:${shopKey(row)}`));
    for (const previous of old) {
      check(previous.shop_name && shops.has(`${previous.platform}:${shopKey(previous)}`), '已有店铺未返回，停止替换');
      const row = fresh.get(keyOf(previous));
      if (!row) {
        check(previous.order_time && previous.order_time < range.start, '近90天已有订单未在新批次中找到，停止替换');
        continue;
      }
      check(shopKey(previous) === shopKey(row), '同订单号跨店冲突');
      // 仅凭已关联的支付明细允许从店铺币种切换到原币，禁止跨币种沿用退款。
      const fromExcel = previous.source === 'lingxing-excel' && row.platform === 'shopify';
      if (fromExcel || previous.excelFinancials) {
        const raw = JSON.parse(row.raw_data);
        raw.excelFinancials = fromExcel ? {
          currency: previous.currency, total_amount: previous.total_amount, paid_amount: previous.paid_amount,
        } : typeof previous.excelFinancials === 'string' ? JSON.parse(previous.excelFinancials) : previous.excelFinancials;
        const excel = raw.excelFinancials;
        // 零元单没有付款流水，已有领星导出能确认零元原币时沿用其币种。
        if (recentOnly && row.platform === 'shopify' && row.paid_amount === '0.00' &&
            excel?.paid_amount != null && Number(excel.paid_amount) === 0 &&
            ['EUR', 'GBP'].includes(excel.currency) && raw.transaction?.realPayAmount?.currency === 'USD') {
          raw.originalPayment = { currency: excel.currency, amount: '0.00', source: 'lingxing-excel' };
          row.currency = excel.currency;
          row.freight_amount = row.discount_amount = null;
        }
        row.raw_data = JSON.stringify(raw);
      }
      if (previous.currency && previous.currency !== row.currency) {
        const raw = JSON.parse(row.raw_data);
        const original = row.platform === 'shopify' && raw.originalPayment?.currency === row.currency &&
          raw.originalPayment.amount === row.paid_amount && raw.transaction?.realPayAmount?.currency === previous.currency;
        const legacy = !recentOnly && fromExcel && ['EUR', 'GBP'].includes(previous.currency) && row.currency === 'USD';
        check((original || legacy) && row.paid_amount !== null && Number(previous.refund_amount) === 0,
          '同订单币种变动，停止替换');
      }
      row.id = previous.id;
      row.created_at = previous.created_at;
      row.is_counted = row.status_code === 'cancelled' ? 0 : previous.is_counted;
      row.refund_amount ??= previous.refund_amount;
      row.logistics_no ??= previous.logistics_no;
      row.logistics_company = previous.logistics_company;
    }
    const shopifyCurrencies = {};
    let changedCurrency = 0;
    for (const previous of old) {
      const row = fresh.get(keyOf(previous));
      if (row && previous.currency !== row.currency) changedCurrency++;
    }
    for (const row of rows) {
      if (row.platform === 'shopify') shopifyCurrencies[row.currency] = (shopifyCurrencies[row.currency] || 0) + 1;
    }
    const report = { range, ...counts, old: old.length, applied: apply, changedCurrency, shopifyCurrencies };
    if (recentOnly) {
      // 匹配同一批次的业务字段，排除两库各自维护的主键和业绩标记。
      const digest = createHash('sha256');
      for (const row of rows) digest.update(JSON.stringify([row.platform, ...verifiedFields.map(field => row[field])]));
      report.paid = { amazon: 0, shopify: 0 };
      for (const row of rows) {
        if (row.status_code === 'paid') report.paid[row.platform]++;
      }
      report.orderDigest = digest.digest('hex');
    }
    if (verify) {
      verifyRows(old, fresh);
      report.verified = old.length;
    }
    if (!apply) { await db.rollback(); return report; }
    if (recentOnly) {
      for (let i = 0; i < old.length; i += 1000) {
        const ids = old.slice(i, i + 1000).map(row => row.id);
        const [removed] = await db.query(`DELETE FROM orders WHERE ${scope} AND id IN (?)`, [...scopeParams, ids]);
        check(removed.affectedRows === ids.length, '待替换订单数量发生变化');
      }
    } else {
      const [removed] = await db.query(`DELETE FROM orders WHERE ${scope}`, scopeParams);
      check(removed.affectedRows === old.length, '待替换订单数量发生变化');
    }
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i + 100).map(row => ({
        id: null, created_at: new Date(), is_counted: 0, logistics_company: null, ...row, refund_amount: row.refund_amount ?? 0,
      }));
      const columns = Object.keys(batch[0]);
      const [inserted] = await db.query('INSERT INTO orders (??) VALUES ?', [columns, batch.map(row => columns.map(c => row[c]))]);
      check(inserted.affectedRows === batch.length && !inserted.warningStatus, '订单写入不完整');
    }
    const [stored] = await db.query(`SELECT platform,${verifiedFields.join(',')},refund_amount FROM orders WHERE ${scope}`, scopeParams);
    const after = recentOnly ? stored.filter(row => fresh.has(keyOf(row))) : stored;
    verifyRows(after, fresh);
    await db.commit();
    return report;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    await db.query("SELECT RELEASE_LOCK('huiyi_lingxing_excel')").catch(() => {});
  }
}

module.exports = { window90, download, replaceSnapshot };
