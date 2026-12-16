const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('../node_modules/jszip');
const { verifyPackage, atomicCopy, restoreCode, safe } = require('../../deploy/release-b2b-20261216.cjs');

test('真实更新包校验通过，篡改文件和越界路径被拒绝', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'b2b-package-'));
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(__dirname, '../../deploy/huiyi-console-b2b-update-20261216.zip')));
    for (const file of Object.values(zip.files)) {
      if (file.dir) continue;
      const target = safe(folder, file.name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, await file.async('nodebuffer'));
    }
    assert.equal(verifyPackage(folder).backendFiles.length, 7);
    fs.appendFileSync(path.join(folder, 'backend/services/b2b-excel.service.js'), '\n// altered');
    assert.throws(() => verifyPackage(folder), /Package checksum/);
    assert.throws(() => safe(folder, '../outside'));
    assert.throws(() => safe(folder, '/absolute'));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('更新失败可恢复旧后端和前端入口，保留已加载页面所需资源', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'b2b-rollback-'));
  const live = path.join(folder, 'live');
  const backup = path.join(folder, 'backup');
  function put(root, relative, value) {
    const output = safe(root, relative);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, value);
  }
  try {
    put(live, 'backend/controller.js', 'new-controller');
    put(live, 'backend/new.js', 'new-file');
    put(live, 'frontend/dist/index.html', 'new-index');
    put(live, 'frontend/dist/assets/new.js', 'new-asset');
    put(backup, 'backend/controller.js', 'old-controller');
    put(backup, 'frontend/dist/index.html', 'old-index');
    put(backup, 'frontend/dist/assets/old.js', 'old-asset');
    atomicCopy(path.join(backup, 'backend/controller.js'), path.join(live, 'backend/controller.js'));
    assert.equal(fs.readFileSync(path.join(live, 'backend/controller.js'), 'utf8'), 'old-controller');
    restoreCode(live, backup, [
      { path: 'backend/controller.js', present: true },
      { path: 'backend/new.js', present: false },
      { path: 'frontend/dist', present: true },
    ]);
    assert.equal(fs.existsSync(path.join(live, 'backend/new.js')), false);
    assert.equal(fs.readFileSync(path.join(live, 'frontend/dist/index.html'), 'utf8'), 'old-index');
    assert.ok(fs.existsSync(path.join(live, 'frontend/dist/assets/old.js')));
    assert.ok(fs.existsSync(path.join(live, 'frontend/dist/assets/new.js')));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
