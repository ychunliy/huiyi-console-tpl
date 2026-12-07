const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const JSZip = require('../backend/node_modules/jszip');
const root = path.resolve(__dirname, '..');
const backendFiles = [
  'backend/app.js', 'backend/controllers/users.controller.js', 'backend/middleware/auth.js',
  'backend/middleware/module-access.js', 'backend/routes/media-admin.routes.js',
  'backend/routes/access.routes.js', 'backend/services/access.service.js',
  'backend/scripts/create-material-account.js', 'backend/scripts/check-access-release.cjs'
];
async function main() {
  const zip = new JSZip(), files = [];
  async function add(relative) {
    const buffer = await fs.readFile(path.join(root, relative));
    files.push({ path: relative, sha256: crypto.createHash('sha256').update(buffer).digest('hex') });
    zip.file(relative, buffer);
  }
  async function folder(relative) {
    for (const item of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      const file = relative + '/' + item.name;
      if (item.isDirectory()) await folder(file); else await add(file);
    }
  }
  for (const file of [...backendFiles, 'deploy/release-access.cjs', 'deploy/access-update.md']) await add(file);
  await folder('frontend/dist');
  zip.file('release-manifest.json', JSON.stringify({ release: 'erp-access-20261207', createdAt: new Date().toISOString(), backendFiles, files }, null, 2));
  const archive = path.join(root, 'deploy/huiyi-console-production-access-update.zip');
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  await fs.writeFile(archive, bytes);
  const verified = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const entry of files) {
    const buffer = await verified.file(entry.path).async('nodebuffer');
    if (crypto.createHash('sha256').update(buffer).digest('hex') !== entry.sha256) throw new Error('Archive mismatch');
  }
  if (Object.keys(verified.files).some(name => /(^|\/)\.env|node_modules|uploads|ecosystem/.test(name))) throw new Error('Unexpected configuration or data in release');
  console.log(JSON.stringify({ archive, bytes: bytes.length, files: files.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
