const fs = require('node:fs/promises');
const ExcelJS = require('exceljs');
const { amountCents, loadConfig, readSnapshot } = require('../services/tmall-orders.service.cjs');

const sampleStatuses = new Map([
  ['买家已付款', 'paid'], ['买家已付款，等待卖家发货', 'paid'], ['等待卖家发货', 'paid'],
  ['卖家已发货', 'shipped'], ['卖家已发货，等待买家确认', 'shipped'], ['等待买家确认收货', 'shipped'],
]);

async function compareReport(filename, { orders, range, asOf }, scope) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await fs.readFile(filename));
  const sheet = book.worksheets[0];
  const headers = sheet?.getRow(1).values || [];
  const columns = ['订单编号', '订单状态', '订单创建时间', '买家实付金额'].map(name => headers.indexOf(name));
  if (columns.includes(-1)) throw new Error('千牛报表缺少订单编号、订单状态、订单创建时间或买家实付金额。');

  const report = { unique: 0, matched: 0, missing: 0, apiOnly: 0, outsideWindow: 0, statusMismatch: 0, amountMismatch: 0, dateMismatch: 0 };
  const statuses = new Set(scope ? [scope] : []);
  const seen = new Set();
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    const [id, label, created, amount] = columns.map(column => row.getCell(column).value);
    if (typeof id !== 'string' || !/^[1-9]\d{0,63}$/.test(id) || seen.has(id)) {
      throw new Error('千牛报表包含缺失、非文本格式或重复的订单编号。');
    }
    const status = sampleStatuses.get(label);
    if (!status || typeof created !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(created)) {
      throw new Error('千牛报表包含未识别的订单状态或创建时间。');
    }
    if (scope && status !== scope) throw new Error('千牛报表中的订单状态与指定的对账状态不符。');
    statuses.add(status);
    seen.add(id);
    report.unique++;
    if (created < range.start || created > asOf) { report.outsideWindow++; return; }
    const current = orders.get(id);
    if (!current) { report.missing++; return; }
    const statusMatches = current.status === status;
    const dateMatches = current.created === created;
    const amountMatches = current.paidCents === amountCents(amount);
    if (!statusMatches) report.statusMismatch++;
    if (!dateMatches) report.dateMismatch++;
    if (!amountMatches) report.amountMismatch++;
    if (statusMatches && dateMatches && amountMatches) report.matched++;
  });
  if (!statuses.size) throw new Error('空报表请指定 --status paid 或 --status shipped。');
  for (const order of orders.values()) {
    if (statuses.has(order.status) && !seen.has(order.id)) report.apiOnly++;
  }
  return report;
}

async function main(args) {
  const validScope = args.length === 4 && args[2] === '--status' && ['paid', 'shipped'].includes(args[3]);
  if (args.length && (args[0] !== '--compare' || !args[1] || (args.length !== 2 && !validScope))) {
    throw new Error('用法：node --env-file=<私有配置文件> scripts/check-tmall-orders.cjs [--compare <千牛订单报表.xlsx> [--status paid|shipped]]');
  }
  const snapshot = await readSnapshot(loadConfig());
  const { range, asOf, orders } = snapshot;
  const summary = { paid: 0, shipped: 0 };
  for (const row of orders.values()) summary[row.status]++;
  const comparison = args.length ? await compareReport(args[1], snapshot, args[3]) : undefined;
  console.log(JSON.stringify({ range, asOf, ...summary, comparison }));
  if (comparison && (comparison.apiOnly || comparison.matched !== comparison.unique)) process.exitCode = 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { compareReport };
