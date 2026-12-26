const fs = require('node:fs');
const path = require('node:path');
const { decimalSum } = require('./b2b-excel.service');

const csv = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
const valid = value => value != null && /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(value));

function exportPaidShipped(orders, window, directory) {
  const rows = [];
  const matchedOrders = [];
  const counts = { orders: orders.length, paidProxy: 0, shipped: 0, both: 0, partialShipment: 0,
    unknownReceipt: 0, unknownShipment: 0, overReceipt: 0 };
  for (const order of orders) {
    const lines = order.SOLines;
    const receiptValues = lines.map(line => line.SOLineSumInfo?.SumRecMoneyAC);
    const receiptKnown = receiptValues.every(valid) && valid(order.TotalMoneyAC) && Boolean(order.AC?.Code);
    const received = receiptValues.every(valid) ? decimalSum(receiptValues) : '';
    const paid = receiptKnown && Number(order.TotalMoneyAC) > 0 && Number(received) >= Number(order.TotalMoneyAC);
    const quantities = lines.map(line => [line.OrderByQtyTU, line.SOLineSumInfo?.SumShipQtyTU]);
    const shipmentKnown = quantities.every(([ordered, shipped]) => valid(ordered) && valid(shipped)
      && Number(ordered) >= 0 && Number(shipped) >= 0) && quantities.some(([ordered]) => Number(ordered) > 0);
    const shipLines = shipmentKnown ? quantities.filter(([ordered]) => Number(ordered) > 0) : [];
    const shipped = shipmentKnown && shipLines.every(([ordered, actual]) => Number(actual) >= Number(ordered));
    const partial = shipmentKnown && !shipped && shipLines.some(([, actual]) => Number(actual) > 0);
    if (!receiptKnown) counts.unknownReceipt++;
    if (!shipmentKnown) counts.unknownShipment++;
    if (paid) counts.paidProxy++;
    if (paid && Number(received) > Number(order.TotalMoneyAC)) counts.overReceipt++;
    if (shipped) counts.shipped++;
    if (partial) counts.partialShipment++;
    if (paid && shipped) counts.both++;
    if (!paid || !shipped) continue;
    matchedOrders.push(order);
    rows.push([order.DocNo, order.BusinessDate.slice(0, 10), order.Status.Name, order.AC?.Code,
      order.TotalMoneyAC, order.PreRecMoneyAC, received,
      !receiptKnown ? '待核实' : paid ? '达到订单总额' : '低于订单总额或非正额订单',
      !shipmentKnown ? '待核实' : shipped ? '全部发货' : partial ? '部分发货' : '未发货',
      lines.length, shipLines.filter(([ordered, actual]) => Number(actual) >= Number(ordered)).length]);
  }
  rows.sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0]));
  const header = ['销售订单号', '业务日期', '订单审批状态', '核算币种编码', '订单总额', '预收金额',
    '累计收款金额', '收款口径', '发货口径', '明细行数', '已足量发货行数'];
  const output = path.join(directory, 'U9-B端已收足且全部发货-' + window.end + '.csv');
  fs.writeFileSync(output, '\uFEFF' + [header, ...rows].map(row => row.map(csv).join(',')).join('\r\n') + '\r\n');
  return { summary: { file: path.basename(output), exported: rows.length, ...counts }, matchedOrders };
}

module.exports = { exportPaidShipped };
