const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const JSZip = require('../backend/node_modules/jszip');
const excel = require('../backend/services/b2b-excel.service');
const XLSX = require('../backend/node_modules/xlsx');
const { readSource } = require('../deploy/import-b2b-20261216.cjs');
const root = path.resolve(__dirname, '..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

async function main() {
  const files = {
    'SO20261216.xlsx': fs.readFileSync('D:/下载/SO20261216.xlsx'),
    'import-b2b-20261216.cjs': fs.readFileSync(path.join(root, 'deploy/import-b2b-20261216.cjs')),
    'reconciliation.cjs': Buffer.from(fs.readFileSync(path.join(root, 'backend/services/b2b-reconciliation.service.js'), 'utf8')
      .replace("require('./b2b-excel.service')", "require('/www/wwwroot/console-tpl/backend/services/b2b-excel.service')")),
  };
  const manifest = {
    release: 'b2b-import-20261216', createdAt: new Date().toISOString(),
    source: { name: 'SO20261216.xlsx', sha256: hash(files['SO20261216.xlsx']) },
    expected: { orders: 1368, lines: 3357, quantity: '290955', amount: '5289691.03' },
    deployedServiceHash: hash(fs.readFileSync(path.join(root, 'backend/services/b2b-excel.service.js'))),
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hash(bytes)])),
  };
  // Reuse the independent original-cell check before distributing any data.
  const source = readSource('D:/下载', manifest, excel, XLSX);
  const zip = new JSZip();
  for (const [name, bytes] of Object.entries(files)) zip.file(name, bytes);
  zip.file('import-manifest.json', JSON.stringify(manifest, null, 2));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const checked = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (hash(await checked.file(name).async('nodebuffer')) !== expected) throw new Error('Archive verification failed');
  }
  const output = path.join(root, 'deploy/huiyi-b2b-import-20261216.zip');
  fs.writeFileSync(output, bytes);
  fs.writeFileSync(output + '.sha256', hash(bytes) + '  ' + path.basename(output) + '\n');
  console.log(JSON.stringify({ output, bytes: bytes.length, sourceCheckedCells: source.checked, ...source.actual, sha256: hash(bytes) }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
