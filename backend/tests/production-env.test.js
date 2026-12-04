const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('production loads its own settings and refuses missing or test configuration', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'erp-production-'));
  try {
    mkdirSync(path.join(folder, 'config'));
    copyFileSync(path.join(__dirname, '../config/load-env.js'), path.join(folder, 'config/load-env.js'));
    writeFileSync(path.join(folder, '.env'), 'DB_NAME=huiyi_test\nJWT_SECRET=development-only\n');
    const source = [
      'APP_ENV=production', 'NODE_ENV=production', 'HOST=127.0.0.1', 'PORT=3000',
      'DB_HOST=127.0.0.1', 'DB_PORT=3306', 'DB_NAME=existing_erp_production',
      'DB_USER=existing_erp_user', 'DB_PASSWORD=test-password-only',
      'JWT_SECRET=existing-production-jwt', 'MEDIA_SERVICE_URL=http://127.0.0.1:3005',
      `MEDIA_SERVICE_KEY=${'p'.repeat(64)}`
    ].join('\n');
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(APP_ENV|NODE_ENV|HOST|PORT|DB_|JWT_|MEDIA_)/.test(name)) delete env[name];
    const evaluate = (extra = {}) => spawnSync(process.execPath, ['--eval', "require('./config/load-env'); console.log(JSON.stringify({database:process.env.DB_NAME,media:process.env.MEDIA_SERVICE_URL,jwt:process.env.JWT_SECRET}));"], {
      cwd: folder, env: { ...env, APP_ENV: 'production', ...extra }, encoding: 'utf8'
    });
    const missing = evaluate();
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Missing backend\/\.env\.production/);
    writeFileSync(path.join(folder, '.env.production'), source);
    const valid = evaluate();
    assert.equal(valid.status, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout), {
      database: 'existing_erp_production', media: 'http://127.0.0.1:3005', jwt: 'existing-production-jwt'
    });
    for (const extra of [
      { DB_NAME: 'huiyi_test' }, { DB_NAME: 'console_backend_test' },
      { MEDIA_SERVICE_URL: 'http://127.0.0.1:3001' },
      { MEDIA_SERVICE_URL: 'https://h5kanban-test.geeksdom.com.cn' },
      { MEDIA_SERVICE_KEY: 'short' }, { DB_PASSWORD: '' }
    ]) assert.notEqual(evaluate(extra).status, 0, JSON.stringify(Object.keys(extra)));
    const preserved = evaluate({ JWT_SECRET: 'existing-process-jwt' });
    assert.equal(preserved.status, 0, preserved.stderr);
    assert.equal(JSON.parse(preserved.stdout).jwt, 'existing-process-jwt');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
