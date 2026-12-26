const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { setTimeout: sleep } = require('node:timers/promises');
const { loadConfig, listOrdersForWindow, rolling90Windows } = require('../services/jushuitan-client.service.cjs');
const { SHOPS, normalizeShop, writeSnapshot } = require('../services/jushuitan-local-orders.service.cjs');

const backend = path.resolve(__dirname, '..');
const productionBackend = '/www/wwwroot/console-tpl/backend';

function credentials(target, now) {
  const dir = target === 'local' ? path.join(process.env.LOCALAPPDATA || '', 'HuiyiERP') : '/etc/huiyi-jushuitan';
  const config = target === 'local' ? path.join(backend, '.env.jushuitan.local') : path.join(dir, 'jushuitan.env');
  const tokenFile = path.join(dir, 'jushuitan-token.local');
  let values, token;
  try {
    if (target === 'production' && (fs.statSync(config).mode & 0o077 || fs.statSync(tokenFile).mode & 0o077)) {
      throw new Error();
    }
    values = require('node:util').parseEnv(fs.readFileSync(config, 'utf8'));
    token = JSON.parse(fs.readFileSync(tokenFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('聚水潭同步：无法读取专用配置或 Token 文件，请检查位置和访问权限。');
  }
  const ttl = Date.parse(token?.expires_at_utc) - now;
  if (!(ttl > 0)) throw new Error('聚水潭同步：Token 已过期或无效，请续期。本次未变更订单。');
  if (ttl < 7 * 86_400_000) console.warn('聚水潭同步：Token 不足 7 天到期，请尽快续期。');
  return loadConfig({ ...values, JUSHUITAN_ACCESS_TOKEN: token?.access_token });
}

function databaseConfig(target) {
  const online = target === 'production';
  if (online) process.env.APP_ENV = 'production';
  else if ([process.env.APP_ENV, process.env.NODE_ENV].some(v => v && !['local', 'development', 'test'].includes(v))) {
    throw new Error('聚水潭同步：本地同步不能在其他环境执行。');
  }
  require(path.join(online ? productionBackend : backend, 'config', 'load-env'));
  const env = process.env;
  const expected = online ? 'console-backend' : 'huiyi_test';
  if (env.DB_NAME !== expected || (!online && !['127.0.0.1', 'localhost'].includes(env.DB_HOST))
    || (!online && [env.APP_ENV, env.NODE_ENV].some(v => v && !['local', 'development', 'test'].includes(v)))) {
    throw new Error('聚水潭同步：数据库不是指定的本地测试库或正式库，停止。');
  }
  return { host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD,
    database: expected, charset: 'utf8mb4', dateStrings: true, connectTimeout: 10000 };
}

async function main([target, mode = 'check', ...extra]) {
  if (!['local', 'production'].includes(target) || !['check', 'apply'].includes(mode) || extra.length) {
    throw new Error('聚水潭同步：用法 sync-jushuitan-orders.cjs local|production [check|apply]');
  }
  const anchorNow = Date.now();
  const auth = credentials(target, anchorNow);
  const dbConfig = databaseConfig(target);
  const windows = rolling90Windows(anchorNow);
  const nowCST = new Date(anchorNow + 8 * 3_600_000).toISOString();
  const range = { start: windows[0].start, end: windows.at(-1).end, syncDate: nowCST.slice(0, 10),
    until: nowCST.slice(11, 19) };
  console.log(JSON.stringify({ event: 'JST_SYNC_STARTED', target, mode, range }));
  const batches = new Map();
  for (const shop of SHOPS) {
    const orders = [];
    for (const { start, end } of windows) {
      await sleep(1_150);
      try {
        const options = { anchorNow, includeToday: true, pageDelayMs: 1_150, retryCode200: true };
        for (const row of await listOrdersForWindow(auth, shop.shopId, start, end, options)) {
          orders.push(row);
        }
      } catch (error) {
        throw new Error(`聚水潭同步：${shop.platform} ${start} 至 ${end} 读取失败：${error.message}`);
      }
    }
    batches.set(shop.platform, normalizeShop(orders, shop, range));
    console.log(JSON.stringify({ event: 'JST_SHOP_FETCHED', platform: shop.platform, orders: orders.length }));
  }
  const runtimeRequire = target === 'production' ? createRequire(path.join(productionBackend, 'package.json')) : require;
  const db = await runtimeRequire('mysql2/promise').createConnection(dbConfig);
  let report;
  try {
    report = await writeSnapshot(db, batches, range, { target, apply: mode === 'apply' });
  } finally {
    await db.end().catch(() => {});
  }
  console.log(JSON.stringify({ event: mode === 'apply' ? 'JST_SYNC_VERIFIED' : 'JST_CHECK_OK', target, range, report }));
}

main(process.argv.slice(2)).catch(error => {
  const reason = /^(聚水潭|缺少或未完整配置 JUSHUITAN_)/.test(error.message)
    ? error.message : /^[A-Z][A-Z_0-9]{2,50}$/.test(error.code ?? '') ? error.code : '配置或数据异常';
  console.error(JSON.stringify({ event: 'JST_SYNC_FAILED', reason }));
  process.exitCode = 1;
});
