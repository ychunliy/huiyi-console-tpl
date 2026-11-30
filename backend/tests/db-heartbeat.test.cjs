const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../config/db.js'), 'utf8');

function heartbeat({ acquireError, pingError } = {}) {
  const calls = { acquired: 0, pinged: 0, released: 0, errors: [] };
  let tick;
  const db = {
    async getConnection() {
      calls.acquired++;
      if (acquireError) throw new Error('acquire failed');
      return {
        async ping() {
          calls.pinged++;
          if (pingError) throw new Error('ping failed');
        },
        release() { calls.released++; },
      };
    },
  };
  vm.runInNewContext(source, {
    require(name) {
      assert.equal(name, 'mysql2');
      return { createPool: () => ({
        promise: () => db,
        getConnection() { throw new Error('Callback pool must not be awaited'); },
        on() {},
      }) };
    },
    module: { exports: {} },
    process: { env: { DB_USER: 'heartbeat-test' }, on() {} },
    console: { log() {}, error(...args) { calls.errors.push(args); } },
    setInterval(callback, interval) {
      assert.equal(interval, 30000);
      tick = callback;
    },
  });
  return { tick, calls };
}

test('正常心跳使用 Promise 连接，每次检查后归还，频率保持30秒', async () => {
  const { tick, calls } = heartbeat();
  for (let i = 0; i < 25; i++) await tick();
  assert.equal(calls.acquired, 25);
  assert.equal(calls.pinged, 25);
  assert.equal(calls.released, 25);
  assert.equal(calls.errors.length, 0);
});

test('ping 失败仍归还连接，下一次心跳可以继续', async () => {
  const { tick, calls } = heartbeat({ pingError: true });
  await tick();
  await tick();
  assert.equal(calls.acquired, 2);
  assert.equal(calls.released, 2);
  assert.equal(calls.errors.length, 2);
});

test('取连接失败时记录错误，不对空连接调用 ping 或 release', async () => {
  const { tick, calls } = heartbeat({ acquireError: true });
  await tick();
  assert.equal(calls.acquired, 1);
  assert.equal(calls.pinged, 0);
  assert.equal(calls.released, 0);
  assert.equal(calls.errors.length, 1);
});
