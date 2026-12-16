// Downloads and validates U9 data only. No database module or writes.
const fs = require('node:fs');
const path = require('node:path');
const { createU9Client } = require('../services/u9-client.service');
const { downloadSnapshot } = require('../services/u9-snapshot.service');

async function main() {
  const output = path.resolve(__dirname, '../u9-diagnostics.local', 'run-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(output, { recursive: true });
  try {
    const result = await downloadSnapshot(createU9Client(), { onProgress: progress => console.log(JSON.stringify(progress)) });
    fs.writeFileSync(path.join(output, 'orders.json'), JSON.stringify(result.orders));
    const report = { time: new Date().toISOString(), organization: result.organization, window: result.window, ...result.report };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, output }));
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ time: new Date().toISOString(),
      message: error.message, databaseModified: false }, null, 2));
    throw error;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
