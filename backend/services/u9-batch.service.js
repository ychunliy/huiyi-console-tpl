const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { COLUMNS, decimalSum, excelDate, parseB2bWorkbook } = require('./b2b-excel.service');
const { mapSalesLine } = require('./u9-sales-line.service');

function cell(column, value) {
  assert.ok(value != null, `U9缺少字段 ${column.label}`);
  if (column.numeric || column.key === 'line_no') {
    assert.ok(String(value).trim() && Number.isFinite(Number(value)), `无效数字 ${column.label}`);
    assert.equal(decimalSum([Number(value)]), decimalSum([value]), `数值精度损失 ${column.label}`);
    return Number(value);
  }
  if (column.key === 'biz_date') {
    const date = excelDate(value);
    assert.ok(date, '业务日期无效');
    return Date.parse(date + 'T00:00:00Z') / 86400000 + 25569;
  }
  if (column.key === 'created_time') {
    const time = excelDate(value, true);
    assert.ok(time, '客户创建时间无效');
    return time.replaceAll('-', '.');
  }
  return String(value);
}

function buildBatch(result) {
  const { orders, report, organization, window } = result;
  assert.equal(organization, '110');
  assert.ok(report.sourceInventoryMatched && report.repeatedDownloadMatched);
  const sourceName = 'SO' + window.end.replaceAll('-', '') + '.xlsx';
  const rows = [];
  const lines = [];
  for (const order of orders) {
    for (const line of order.SOLines) {
      const mapped = mapSalesLine(order, line);
      rows.push(COLUMNS.map(column => cell(column, mapped[column.key])));
      lines.push(line);
    }
  }
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([COLUMNS.map(column => column.label), ...rows]);
  XLSX.utils.book_append_sheet(book, sheet, '销售订单');
  const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
  const parsed = parseB2bWorkbook(bytes, sourceName);
  const items = parsed.flatMap(order => order.items);
  assert.equal(parsed.length, report.sourceOrders);
  assert.equal(items.length, report.sourceLines);
  for (const item of items) {
    assert.deepEqual(JSON.parse(item.raw_data).values, rows[item.source_row - 2], '42列回读与源数据不一致');
  }
  const expected = { orders: report.sourceOrders, lines: report.sourceLines,
    quantity: decimalSum(lines.map(line => line.OrderByQtyTU)), amount: decimalSum(lines.map(line => line.TotalMoneyAC)) };
  assert.equal(decimalSum(items.map(item => item.quantity)), expected.quantity);
  assert.equal(decimalSum(items.map(item => item.tax_amount)), expected.amount);
  return { bytes, expected, sourceName };
}

module.exports = { buildBatch };
