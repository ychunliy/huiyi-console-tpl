// Compare at internal ERP order number grain. Missing money is not a matched amount.
function compareOrders(api, local) {
  const byId = new Map(local.map(r => [r.order_no, r]));
  if (byId.size !== local.length || new Set(api.map(r => r.order_no)).size !== api.length) {
    throw new Error('聚水潭对账：内部订单号重复。');
  }
  const report = { apiRows: api.length, localRows: local.length, apiOnly: 0, localOnly: 0, identityMismatch: 0,
    statusMismatch: 0, amountMismatch: 0, amountMatched: 0, amountUnverified: 0 };
  for (const row of api) {
    const saved = byId.get(row.order_no);
    if (!saved) { report.apiOnly++; continue; }
    byId.delete(row.order_no);
    if (row.order_time !== saved.order_time || row.online_order_no !== saved.online_order_no) report.identityMismatch++;
    if (row.order_status !== saved.order_status) report.statusMismatch++;
    const money = ['currency', 'total_amount', 'paid_amount'];
    if (money.some(k => row[k] !== saved[k])) report.amountMismatch++;
    else if (money.every(k => row[k] != null)) report.amountMatched++;
    else report.amountUnverified++;
  }
  report.localOnly = byId.size;
  return report;
}

module.exports = { compareOrders };
