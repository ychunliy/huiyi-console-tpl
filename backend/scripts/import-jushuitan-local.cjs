const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const mysql = require('mysql2/promise');
const { loadConfig, listOrdersForWindow, last90Windows } = require('../services/jushuitan-client.service.cjs');
const { SHOPS, normalizeShop, writeLocal } = require('../services/jushuitan-local-orders.service.cjs');
const { compareOrders } = require('../services/jushuitan-reconcile.service.cjs');

async function main() {
  const args = process.argv.slice(2);
  if (!['', '--apply', '--reconcile'].includes(args.join(' ')) || args.length > 1) throw new Error('聚水潭本地导入：参数无效');
  require('../config/load-env');
  const env = process.env;
  if (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) || env.DB_NAME !== 'huiyi_test' ||
    [env.APP_ENV, env.NODE_ENV].some(v => v && !['local', 'development', 'test'].includes(v))) {
    throw new Error('聚水潭本地导入：只允许导入本机 huiyi_test，已停止。');
  }
  process.loadEnvFile(path.join(__dirname, '..', '.env.jushuitan.local'));
  // Check again: independently supplied credential file must never switch database target.
  if (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) || env.DB_NAME !== 'huiyi_test') {
    throw new Error('聚水潭本地导入：本机配置异常，已停止。');
  }
  let token;
  try {
    token = JSON.parse(readFileSync(path.join(env.LOCALAPPDATA, 'HuiyiERP', 'jushuitan-token.local'), 'utf8'));
  } catch {
    throw new Error('聚水潭本地导入：无法读取本机保存的 Token。');
  }
  if (!(Date.parse(token.expires_at_utc) > Date.now())) throw new Error('聚水潭本地导入：本机 Token 已过期或无效。');
  const auth = loadConfig({ ...env, JUSHUITAN_ACCESS_TOKEN: token.access_token });
  const anchorNow = Date.now();
  const windows = last90Windows(anchorNow);
  const range = { start: windows[0].start, end: windows.at(-1).end,
    syncDate: new Date(anchorNow + 8 * 3_600_000).toISOString().slice(0, 10) };
  console.log(`北京时间：${range.start} 至 ${range.end}（不含今天）。`);
  const batches = new Map();
  try {
    for (const shop of SHOPS) {
      const orders = [];
      for (const [i, { start, end }] of windows.entries()) {
        await sleep(400);
        try { orders.push(...await listOrdersForWindow(auth, shop.shopId, start, end, { anchorNow })); }
        catch (error) {
          throw new Error(`聚水潭本地导入：${shop.name} ${start} 至 ${end} 读取失败：${error.message}`);
        }
        if ((i + 1) % 4 === 0 || i + 1 === windows.length) console.log(`${shop.name} 已完成 ${i + 1}/${windows.length} 段。`);
      }
      const rows = normalizeShop(orders, shop, range);
      batches.set(shop.platform, rows);
      console.log(`${shop.name}：${rows.length} 条 ERP 订单，未标币种 ${rows.filter(r => !r.currency).length} 条，实付未确认 ${rows.filter(r => r.paid_amount == null).length} 条。`);
      console.log(`${shop.name}：已付款待审核 ${rows.filter(r => r.order_status === 'WaitConfirm').length} 单。`);
    }
    if (!args.length) { console.log('只读试拉完成，未写入数据库。'); return; }
    const db = await mysql.createConnection({
      host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD,
      database: 'huiyi_test', charset: 'utf8mb4', dateStrings: true, connectTimeout: 10000,
    });
    try {
      if (args[0] === '--reconcile') {
        let mismatch = false;
        for (const shop of SHOPS) {
          const [local] = await db.execute(`SELECT order_no, online_order_no, order_time, order_status,
            currency, total_amount, paid_amount FROM orders WHERE platform=? AND order_time>=?
            AND order_time<=? AND JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source'))=?
            AND JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.shopId'))=?`,
          [shop.platform, range.start + ' 00:00:00', range.end + ' 23:59:59', 'jushuitan-api', String(shop.shopId)]);
          const report = compareOrders(batches.get(shop.platform), local);
          console.log(`${shop.name} 逐单核对：${JSON.stringify(report)}`);
          mismatch ||= !!(report.apiOnly || report.localOnly || report.identityMismatch || report.statusMismatch || report.amountMismatch);
        }
        console.log('仅核对接口与本地库，未写库，未与聚水潭后台导出或退款数据对账。');
        if (mismatch) process.exitCode = 2;
        return;
      }
      const report = await writeLocal(db, batches, range);
      console.log('已写入本机测试库并复核：' + JSON.stringify(report));
    } finally { await db.end(); }
  } finally {
    batches.clear();
  }
}

main().catch((error) => {
  const reason = /^(聚水潭|缺少或未完整配置 JUSHUITAN_)/.test(error.message)
    ? error.message : /^[A-Z][A-Z_0-9]{2,50}$/.test(error.code ?? '') ? error.code : '配置或数据异常';
  console.error(reason);
  process.exitCode = 1;
});
