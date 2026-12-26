const source = 'tmall-api';
const shop = 'GR旗舰店';
const sourceSql = "JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.source'))";
const sellerSql = "JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.seller'))";
const labels = { paid: '买家已付款', shipped: '卖家已发货，等待买家确认' };

async function saveSnapshot(db, { orders, range, asOf, upsertOnly = false }, seller, money) {
  await db.beginTransaction();
  try {
    const [existing] = await db.query(`SELECT id, order_no, shop_name, status_code, raw_data,
      DATE_FORMAT(order_time, '%Y-%m-%d %H:%i:%s') AS order_time,
      ${sourceSql} AS source, ${sellerSql} AS seller FROM orders WHERE platform = 'tmall' FOR UPDATE`);
    const byId = new Map(existing.map(row => [row.order_no, row]));
    const summary = { paid: 0, shipped: 0, removedFromView: 0 };
    for (const order of orders.values()) {
      const previous = byId.get(order.id);
      if (previous && (previous.order_time !== order.created || previous.shop_name?.trim().toLowerCase() !== shop.toLowerCase() ||
        (previous.source !== 'tmall' && (previous.source !== source || previous.seller !== seller)))) {
        throw new Error('天猫：订单号与已有订单的店铺、下单时间或来源冲突。');
      }
      const priorRaw = typeof previous?.raw_data === 'string' ? JSON.parse(previous.raw_data) : previous?.raw_data;
      if (priorRaw?.snapshotAt > asOf) throw new Error('天猫：已有更新批次。');
      const refundKnown = order.refundAmount != null || previous?.source === 'tmall' || priorRaw?.refundKnown === true;
      const raw = {
        source, seller, refundKnown, snapshotAt: asOf,
        order: { 订单编号: order.id, 订单状态: labels[order.status], 店铺名称: shop },
        items: order.items.length ? order.items : priorRaw?.items ?? [],
      };
      const row = {
        order_status: labels[order.status], status_code: order.status, is_counted: order.status === 'shipped' ? 1 : 0,
        paid_amount: money(order.paidCents), sync_date: range.end, raw_data: JSON.stringify(raw),
      };
      if (order.refundAmount != null) row.refund_amount = order.refundAmount;
      if (order.payTime) row.pay_time = order.payTime;
      if (order.fulfillTime) row.fulfill_time = order.fulfillTime;
      if (order.freight !== null) row.freight_amount = order.freight;
      if (order.quantity) row.item_count = order.quantity;
      if (order.items.length) row.item_kind_count = order.items.length;
      if (order.logisticsNo) row.logistics_no = order.logisticsNo;
      if (order.logisticsCompany) row.logistics_company = order.logisticsCompany;
      if (previous) await db.query('UPDATE orders SET ? WHERE id = ?', [row, previous.id]);
      else await db.query('INSERT INTO orders SET ?', [{ ...row, platform: 'tmall', shop_name: shop, currency: 'CNY',
        order_no: order.id, online_order_no: order.id, order_time: order.created }]);
      summary[order.status]++;
    }
    // A single exported report cannot establish which other orders left the active set.
    if (upsertOnly) {
      await db.commit();
      return summary;
    }
    for (const old of existing) {
      if (old.source !== source || old.seller !== seller || !['paid', 'shipped'].includes(old.status_code) ||
        old.order_time > asOf || orders.has(old.order_no)) continue;
      const raw = typeof old.raw_data === 'string' ? JSON.parse(old.raw_data) : old.raw_data;
      if (raw?.snapshotAt > asOf) throw new Error('天猫：已有更新批次。');
      const label = old.order_time < range.start ? '超出近90天' : '不在本次已付款或已发货范围内';
      await db.query("UPDATE orders SET status_code = 'other', order_status = ?, is_counted = 0 WHERE id = ?", [label, old.id]);
      summary.removedFromView++;
    }
    await db.commit();
    return summary;
  } catch (error) {
    await db.rollback();
    throw error;
  }
}

module.exports = { saveSnapshot };
