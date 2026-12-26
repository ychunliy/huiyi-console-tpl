const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buildBatch } = require('../services/u9-batch.service');
const { inventory, digest, dateWindow } = require('../services/u9-snapshot.service');
const { accountingCurrencies } = require('../services/u9-accounting-currency.service');

const dir = path.resolve(process.argv[2]);
const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
const orders = JSON.parse(fs.readFileSync(path.join(dir, 'orders.json'), 'utf8'));
const { organization, window } = report;
assert.deepEqual(window, dateWindow());
assert.ok(Date.now() - Date.parse(report.time) < 1800000, '需要重新下载');
assert.deepEqual(report.unmappedLineCounts, {});
assert.equal(digest(orders), report.batchDigest, '下载文件已变动');
assert.equal(inventory(orders, organization, window).lineCount, report.sourceLines);
const { bytes, sourceName, expected } = buildBatch({ report, orders, organization, window });
const hash = createHash('sha256').update(bytes).digest('hex');
// Keep the original 42-column Excel file unchanged. Bind the per-order currency
// list to this package, separate from the workbook's own checksum.
const currencies = accountingCurrencies(orders);
const currencyHash = createHash('sha256').update(JSON.stringify(currencies)).digest('hex');
const manifest = { sourceName, hash, expected, currencies, currencyHash, scope: { organization, window },
  createdAt: report.time, mergePaidShipped: report.mergePaidShipped };
fs.writeFileSync(path.join(dir, sourceName), bytes);
fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ status: 'BATCH_READY', ...expected, cells: expected.lines * 42 }));
