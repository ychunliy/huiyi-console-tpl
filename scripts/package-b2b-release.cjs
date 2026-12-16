const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const JSZip = require('../backend/node_modules/jszip');

const root = path.resolve(__dirname, '..');
const backendFiles = [
  'backend/controllers/b2b-orders.controller.js',
  'backend/controllers/order-import.controller.js',
  'backend/routes/b2b-orders.routes.js',
  'backend/services/order-import.service.js',
  'backend/services/b2b-excel.service.js',
  'backend/scripts/migrate-b2b-excel.js',
  'backend/db/migrations/2026-11-10_create_b2b_orders.sql',
];

async function main() {
  const zip = new JSZip();
  const files = [];
  async function add(relative) {
    const bytes = await fs.readFile(path.join(root, relative));
    files.push({ path: relative, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    zip.file(relative, bytes);
  }
  async function folder(relative) {
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Unexpected symlink');
      const name = relative + '/' + entry.name;
      if (entry.isDirectory()) await folder(name);
      else if (entry.isFile()) await add(name);
    }
  }
  for (const name of backendFiles) await add(name);
  await folder('frontend/dist');
  await add('deploy/b2b-update-20261216.md');
  if (files.some(file => /(^|\/)(\.env[^/]*|node_modules|uploads|ecosystem[^/]*|test-results|u9-diagnostics[^/]*)($|\/)/.test(file.path))) {
    throw new Error('Unexpected configuration or data in package');
  }
  zip.file('release-manifest.json', JSON.stringify({
    release: 'b2b-excel-20261216', createdAt: new Date().toISOString(),
    backendFiles, frontendTarget: 'frontend/dist',
    u9AutomaticSyncIncluded: false, databaseRowsIncluded: false, files,
  }, null, 2));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const checked = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const file of files) {
    const content = await checked.file(file.path).async('nodebuffer');
    if (crypto.createHash('sha256').update(content).digest('hex') !== file.sha256) throw new Error('Checksum mismatch');
  }
  const name = 'huiyi-console-b2b-update-20261216.zip';
  const output = path.join(root, 'deploy', name);
  await fs.writeFile(output, bytes);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  await fs.writeFile(output + '.sha256', `${sha256}  ${name}\n`);
  console.log(JSON.stringify({ output, bytes: bytes.length, files: files.length, sha256 }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
