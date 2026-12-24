const { recordId } = require('./jushuitan-client.service.cjs');

const SOURCE = 'jushuitan-api';
const SHOPS = [
  { shopId: 18861567, platform: 'jd', name: 'GR官方旗舰店' },
  { shopId: 18765822, platform: 'douyin', name: 'GR摩托车装备旗舰店' },
];
const statuses = new Map([
  ['WaitPay', 'pending'], ['WaitConfirm', 'paid'], ['Delivering', 'paid'], ['WaitOuterSent', 'paid'],
  ['Sent', 'shipped'], ['Finished', 'completed'], ['Cancelled', 'cancelled'],
]);

function check(condition, message) {
  if (!condition) throw new Error('聚水潭本地导入：' + message);
}

function text(value, max) {
  if (typeof value === 'string' && value.trim() && value.length <= max) return value.trim();
  return null;
}

function number(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value.trim() : '';
}

function cents(value) {
  // decimals stored in ERP are DECIMAL(12,2). Do not round API values to fit.
  const m = /^(\d{1,10})(?:\.(\d{1,2})0*)?$/.exec(number(value));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

const yuan = (value) => value == null || value >= 1e12 ? null : (value / 100).toFixed(2);
const code = (value) => typeof value === 'string' && /^[a-z]{3}$/i.test(value.trim()) ? value.trim().toUpperCase() : null;
function datetime(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?(?:\+08:00)?$/.exec(value);
  if (!m || !Number.isFinite(Date.parse(m[1])) || new Date(m[1]).toISOString().slice(0, 10) !== m[1]) return null;
  return m[1] + ' ' + m[2];
}

function candidate(payment) {
  return payment?.is_order_pay !== false && number(payment?.pay_type) !== '-1' &&
    !['cancelled', 'deleted', 'replace', 'reset', 'reserve'].includes(String(payment?.status ?? '').trim().toLowerCase());
}

function normalizeShop(orders, shop, range) {
  const seen = new Set();
  const paymentOwners = new Map();
  for (const row of orders) {
    for (const p of Array.isArray(row?.pays) ? row.pays : []) {
      const id = recordId(p?.pay_id);
      if (!id || !candidate(p)) continue;
      if (!paymentOwners.has(id)) paymentOwners.set(id, row.o_id);
      else if (paymentOwners.get(id) !== row.o_id) paymentOwners.set(id, null);
    }
  }
  return orders.map((row) => {
    const orderNo = recordId(row?.o_id);
    const orderTime = datetime(row?.order_date);
    check(orderNo && String(row.shop_id) === String(shop.shopId) && !seen.has(orderNo), '店铺或订单号不一致');
    check(orderTime && orderTime.slice(0, 10) >= range.start && orderTime.slice(0, 10) <= range.end, '下单时间超出范围');
    seen.add(orderNo);
    const rowCurrency = code(row.currency);
    const orderStatus = text(row.status, 64);
    const orderStatusCode = statuses.get(orderStatus) || 'other';
    const onlineNo = text(row.so_id, 255) ?? recordId(row.so_id);
    const payments = new Map();
    let invalid = false;
    for (const p of (Array.isArray(row.pays) ? row.pays : []).filter(candidate)) {
      const id = recordId(p?.pay_id);
      const amount = cents(p?.amount);
      const payCurrency = code(p?.currency);
      if (!id || p?.is_order_pay !== true || !rowCurrency || amount === null ||
        (p.currency != null && p.currency !== '' && payCurrency !== rowCurrency) ||
        paymentOwners.get(id) !== row.o_id || (payments.has(id) && payments.get(id) !== amount)) {
        invalid = true;
        continue;
      }
      payments.set(id, amount);
    }
    const paid = !invalid && payments.size ? yuan([...payments.values()].reduce((a, b) => a + b, 0)) : null;
    const total = rowCurrency && yuan(cents(row.pay_amount)) || null;
    let pieces = 0;
    const items = (Array.isArray(row.items) ? row.items : []).filter(i => i && typeof i === 'object').map(i => {
      const qty = /^\d+$/.test(number(i.qty)) ? Number(i.qty) : null;
      if (Number.isSafeInteger(qty) && qty <= 2147483647) pieces += qty;
      return { 商品名称: text(i.name, 500), 商品SKU: text(i.sku_id, 100) ?? recordId(i.sku_id),
        数量: Number.isSafeInteger(qty) && qty <= 2147483647 ? qty : null };
    });
    check(pieces <= 2147483647, '商品总件数异常');
    return {
      platform: shop.platform, shop_name: shop.name, order_no: orderNo, online_order_no: onlineNo,
      order_time: orderTime, pay_time: datetime(row.pay_date), fulfill_time: datetime(row.send_date),
      item_count: pieces, item_kind_count: items.length, currency: rowCurrency,
      total_amount: total, paid_amount: paid, order_status: orderStatus, status_code: orderStatusCode,
      is_counted: 0, sync_date: range.syncDate,
      raw_data: JSON.stringify({ source: SOURCE, shopId: shop.shopId, order: {
        内部单号: orderNo, 线上单号: onlineNo, 下单时间: orderTime, 订单状态: orderStatus,
        金额核验: paid == null ? '支付或币种未确认，不计入业绩' : '未对账，不计入业绩',
        退款核验: '未同步',
      }, items }),
    };
  });
}

const sourceField = "JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source'))";
const shopField = "JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.shopId'))";

async function writeLocal(db, batches, range) {
  check(SHOPS.every(s => Array.isArray(batches.get(s.platform))), '两个店铺的数据尚未全部拉完');
  const [[{ name }]] = await db.query('SELECT DATABASE() AS name');
  check(name === 'huiyi_test', '仅允许写入本机 huiyi_test');
  const [[table]] = await db.query("SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders'");
  check(table?.ENGINE === 'InnoDB', '订单表不支持事务');
  const [[{ acquired }]] = await db.query("SELECT GET_LOCK('huiyi_jushuitan_local_orders', 5) AS acquired");
  check(Number(acquired) === 1, '已有本地导入在执行');
  try {
    await db.beginTransaction();
    const report = [];
    for (const shop of SHOPS) {
      const rows = batches.get(shop.platform);
      const fresh = new Map();
      for (const row of rows) {
        const raw = JSON.parse(row.raw_data);
        check(row.platform === shop.platform && row.shop_name === shop.name && raw.source === SOURCE && raw.shopId === shop.shopId
          && recordId(row.order_no) && !fresh.has(row.order_no), '待导入订单不属于同一店铺或订单号重复');
        fresh.set(row.order_no, row);
      }
      const [existing] = await db.query(`SELECT id, order_no, order_time, ${sourceField} AS source,
        ${shopField} AS shopId FROM orders WHERE platform=? FOR UPDATE`, [shop.platform]);
      let expired = 0;
      for (const old of existing) {
        const own = old.source === SOURCE && old.shopId === String(shop.shopId);
        const next = fresh.get(old.order_no);
        if (next) {
          check(own && next.order_time === old.order_time, '与已有其他来源订单或下单时间冲突，未覆盖');
          next.id = old.id;
        } else if (own) {
          check(rows.length && old.order_time && old.order_time.slice(0, 10) < range.start,
            '接口未返回已有订单，停止替换');
          const [removed] = await db.query(`DELETE FROM orders WHERE id=? AND platform=? AND ${sourceField}=? AND ${shopField}=?`,
            [old.id, shop.platform, SOURCE, String(shop.shopId)]);
          check(removed.affectedRows === 1, '历史订单清理数量有变化');
          expired++;
        }
      }
      const keys = Object.keys(rows[0] ?? {}).filter(k => k !== 'id');
      for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100);
        const updated = batch.filter(r => r.id != null);
        for (const row of updated) {
          const [result] = await db.query(`UPDATE orders SET ? WHERE id=? AND platform=? AND ${sourceField}=? AND ${shopField}=?`,
            [Object.fromEntries(keys.map(k => [k, row[k]])), row.id, shop.platform, SOURCE, String(shop.shopId)]);
          check(result.affectedRows === 1 && !result.warningStatus, '更新订单未通过');
        }
        const added = batch.filter(r => r.id == null);
        if (added.length) {
          const [result] = await db.query('INSERT INTO orders (??) VALUES ?', [keys, added.map(r => keys.map(k => r[k]))]);
          check(result.affectedRows === added.length && !result.warningStatus, '插入订单未通过');
        }
      }
      const [saved] = await db.query(`SELECT order_no, order_time, currency, paid_amount FROM orders
        WHERE platform=? AND ${sourceField}=? AND ${shopField}=?`, [shop.platform, SOURCE, String(shop.shopId)]);
      check(saved.length === rows.length && saved.every(r => {
        const next = fresh.get(r.order_no);
        return next && next.order_time === r.order_time && next.currency === r.currency && next.paid_amount === r.paid_amount;
      }), '导入后核对不一致');
      report.push({ platform: shop.platform, rows: saved.length, expired, missingCurrency: saved.filter(r => !r.currency).length,
        missingPaid: saved.filter(r => r.paid_amount === null).length });
    }
    await db.commit();
    return report;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    await db.query("SELECT RELEASE_LOCK('huiyi_jushuitan_local_orders')").catch(() => {});
  }
}

module.exports = { SHOPS, SOURCE, normalizeShop, writeLocal };
