// Downloads and validates U9 data only. No database module or writes.
const fs = require('node:fs');
const path = require('node:path');
const { createU9Client } = require('../services/u9-client.service');
const { dateWindow, digest, downloadSnapshot } = require('../services/u9-snapshot.service');

const { COLUMNS } = require('../services/b2b-excel.service');
const { mapSalesLine } = require('../services/u9-sales-line.service');

const { downloadMemos, attachMemos } = require('../services/u9-memo.service');
const assert = require('node:assert/strict');

function mappingGaps(orders) {
  const missing = new Map();
  for (const order of orders) {
    for (const line of order.SOLines) {
      const mapped = mapSalesLine(order, line);
      for (const column of COLUMNS) {
        if (mapped[column.key] === undefined) {
          missing.set(column.label, (missing.get(column.label) || 0) + 1);
        }
      }
    }
  }
  return Object.fromEntries(missing);
}

async function main() {
  const output = path.resolve(__dirname, '../u9-diagnostics.local', 'run-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(output, { recursive: true });
  try {
    const client = createU9Client();
    assert.equal(client.organization, '110');
    const now = new Date();
    const memos = await downloadMemos(client, dateWindow(now));
    const result = await downloadSnapshot(client, { now, onProgress: progress => console.log(JSON.stringify(progress)) });
    assert.deepEqual(await downloadMemos(client, result.window), memos, '下载期间备注有变动');
    attachMemos(result.orders, memos);
    fs.writeFileSync(path.join(output, 'orders.json'), JSON.stringify(result.orders));
    const report = { time: new Date().toISOString(), organization: result.organization, window: result.window, ...result.report,
      batchDigest: digest(result.orders), unmappedLineCounts: mappingGaps(result.orders) };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, output }));
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ time: new Date().toISOString(),
      message: error.message, databaseModified: false }, null, 2));
    throw error;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
