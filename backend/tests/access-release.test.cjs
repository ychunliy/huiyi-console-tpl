const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path').posix;
const crypto = require('node:crypto');
const source = fs.readFileSync(require('node:path').join(__dirname, '../../deploy/release-access.cjs'), 'utf8');

async function simulate({ mismatch = false, smokeFailure = false, preflightFailure = false } = {}) {
  const root = '/www/wwwroot/console-tpl', payload = '/bundle';
  const store = new Map(), events = [], errors = [];
  const backendFiles = ['backend/app.js', 'backend/services/access.service.js'];
  const entries = [...backendFiles, 'frontend/dist/index.html', 'frontend/dist/assets/new.js'];
  for (const name of entries) store.set(payload + '/' + name, 'new:' + name);
  const manifest = { release: 'erp-access-20261207', backendFiles, files: entries.map(name => ({ path: name,
    sha256: crypto.createHash('sha256').update(store.get(payload + '/' + name)).digest('hex') })) };
  store.set(payload + '/release-manifest.json', JSON.stringify(manifest));
  store.set(root + '/backend/.env.production', 'private settings');
  store.set(root + '/backend/app.js', 'original backend');
  store.set(root + '/frontend/dist/index.html', 'original index');
  store.set(root + '/frontend/dist/assets/old.js', 'original asset');
  const copy = (from, to) => {
    if (store.has(from)) { store.set(to, store.get(from)); return; }
    const children = [...store.keys()].filter(key => key.startsWith(from + '/'));
    assert.ok(children.length, 'Missing source ' + from);
    for (const key of children) store.set(to + key.slice(from.length), store.get(key));
  };
  const fakeFS = {
    realpathSync: value => value, readFileSync: value => { assert.ok(store.has(value), value); return store.get(value); },
    existsSync: value => store.has(value) || [...store.keys()].some(key => key.startsWith(value + '/')),
    lstatSync: () => ({ isSymbolicLink: () => false }), mkdirSync: () => {},
    writeFileSync: (name, text) => store.set(name, text), cpSync: copy,
    copyFileSync: (from, to) => { events.push('copy:' + to); copy(from, to); },
    readdirSync: dir => [...new Set([...store.keys()].filter(key => key.startsWith(dir + '/')).map(key => key.slice(dir.length + 1).split('/')[0]))],
    renameSync: (from, to) => { events.push('switch-index'); copy(from, to); store.delete(from); },
    rmSync: target => store.delete(target)
  };
  const proc = { platform: 'linux', cwd: () => root, execPath: '/usr/bin/node', env: { MATERIAL_INITIAL_PASSWORD: 'test-password' }, exitCode: 0 };
  const imports = {
    'node:fs': fakeFS, 'node:path': path, 'node:crypto': crypto, 'node:assert/strict': assert,
    'node:child_process': {
      execFileSync(command, args) {
        assert.equal(command, 'pm2');
        if (args[0] === 'jlist') return JSON.stringify([{ name: 'console-backend', pm2_env: {
          status: 'online', pm_cwd: mismatch ? '/wrong' : root + '/backend', pm_exec_path: root + '/backend/app.js', APP_ENV: 'production', env: { APP_ENV: 'production' }
        } }]);
        assert.deepEqual(Array.from(args), ['restart', 'console-backend']); events.push('restart'); return 'restarted';
      },
      spawnSync(node, args) {
        const mode = args[1]; events.push(mode);
        return { status: mode === 'smoke' && smokeFailure || mode === 'preflight' && preflightFailure ? 1 : 0 };
      }
    }
  };
  const result = vm.runInNewContext(source, { __dirname: payload + '/deploy', require: name => imports[name], process: proc,
    console: { log() {}, error: text => errors.push(text) }, fetch: async () => ({ ok: true, json: async () => ({ status: 'ok' }) }),
    AbortSignal, setTimeout, Buffer });
  await result;
  return { store, events, errors, proc, root };
}

test('release verifies APIs before switching the frontend and preserves production settings and old assets', async () => {
  const { store, events, proc, root } = await simulate();
  assert.equal(proc.exitCode, 0);
  assert.equal(store.get(root + '/backend/app.js'), 'new:backend/app.js');
  assert.equal(store.get(root + '/frontend/dist/index.html'), 'new:frontend/dist/index.html');
  assert.equal(store.get(root + '/frontend/dist/assets/old.js'), 'original asset');
  assert.equal(store.get(root + '/backend/.env.production'), 'private settings');
  assert.ok(events.indexOf('smoke') < events.indexOf('switch-index'));
  assert.equal(events.filter(value => value === 'restart').length, 1);
  assert.ok(store.has(root + '/deploy-backups/access-latest.json'));
});

test('unexpected PM2 directory or failed preflight stops before production file changes', async () => {
  for (const options of [{ mismatch: true }, { preflightFailure: true }]) {
    const { store, events, proc, root } = await simulate(options);
    assert.equal(proc.exitCode, 1);
    assert.equal(store.get(root + '/backend/app.js'), 'original backend');
    assert.equal(events.includes('restart'), false);
    assert.equal(events.includes('initialize'), false);
  }
});

test('failed production API verification restores original code and removes newly introduced files', async () => {
  const { store, events, proc, root } = await simulate({ smokeFailure: true });
  assert.equal(proc.exitCode, 1);
  assert.equal(store.get(root + '/backend/app.js'), 'original backend');
  assert.equal(store.has(root + '/backend/services/access.service.js'), false);
  assert.equal(store.get(root + '/frontend/dist/index.html'), 'original index');
  assert.equal(events.filter(value => value === 'restart').length, 2);
  assert.equal(events.includes('switch-index'), false);
});
