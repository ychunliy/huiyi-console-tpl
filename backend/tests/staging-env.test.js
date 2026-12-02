const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('staging refuses production database and media settings before database startup', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'erp-staging-'));
  try {
    mkdirSync(path.join(folder, 'config'));
    copyFileSync(path.join(__dirname, '../config/load-env.js'), path.join(folder, 'config/load-env.js'));
    const setupScript = path.join(__dirname, '../scripts/setup-staging.js');
    mkdirSync(path.join(folder, 'scripts'));
    copyFileSync(setupScript, path.join(folder, 'scripts/setup-staging.js'));
    const template = readFileSync(path.join(__dirname, '../.env.staging.example'), 'utf8');
    writeFileSync(path.join(folder, '.env.staging.example'), template.replace(/\r?\n/g, '\r\n'));
    const setup = () => {
      const result = spawnSync(process.execPath, ['scripts/setup-staging.js'], { cwd: folder, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    setup();
    const generated = readFileSync(path.join(folder, '.env.staging'), 'utf8');
    assert.match(generated, /^JWT_SECRET=[a-f0-9]{64}$/m);
    setup();
    assert.equal(readFileSync(path.join(folder, '.env.staging'), 'utf8'), generated);
    const ready = generated
      .replace('DB_PASSWORD=\n', 'DB_PASSWORD=test-only-password\n')
      .replace('MEDIA_SERVICE_KEY=\n', `MEDIA_SERVICE_KEY=${'t'.repeat(64)}\n`);
    writeFileSync(path.join(folder, '.env.staging'), ready);
    writeFileSync(path.join(folder, '.env'), 'DB_NAME=console-backend\nPORT=3000\n');
    const env = { ...process.env };
    for (const name of new Set([...Object.keys(env).filter(name => /^(APP_ENV|NODE_ENV|HOST|PORT|DB_|JWT_|MEDIA_)/.test(name))])) delete env[name];
    const evaluate = (extra = {}) => spawnSync(process.execPath, ['--eval', "require('./config/load-env'); console.log(JSON.stringify({database:process.env.DB_NAME,port:process.env.PORT,media:process.env.MEDIA_SERVICE_URL}));"], {
      cwd: folder,
      env: { ...env, APP_ENV: 'staging', ...extra },
      encoding: 'utf8'
    });
    const valid = evaluate();
    assert.equal(valid.status, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout.trim()), { database: 'console_backend_test', port: '3003', media: 'http://127.0.0.1:3002' });
    for (const extra of [
      { DB_NAME: 'console-backend' },
      { DB_USER: 'console-backend' },
      { PORT: '3000' },
      { MEDIA_SERVICE_URL: 'http://127.0.0.1:3001' },
      { JWT_SECRET: 'short' },
      { DB_PASSWORD: '' }
    ]) {
      assert.notEqual(evaluate(extra).status, 0, JSON.stringify(Object.keys(extra)));
    }
    rmSync(path.join(folder, '.env.staging'));
    const missing = evaluate();
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Missing backend\/\.env\.staging/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
