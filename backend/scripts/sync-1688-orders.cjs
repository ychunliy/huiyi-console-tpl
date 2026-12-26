const mysql = require('mysql2/promise');
const { loadConfig, createReader } = require('../services/1688-client.service');
const { downloadForSync, replaceSnapshot } = require('../services/1688-orders.service');

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--apply')) throw new Error('1688：仅支持无参数预检或 --apply');
  require('../config/load-env');
  const env = process.env;
  if (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) || !['huiyi_test', 'console_backend_test'].includes(env.DB_NAME) ||
      [env.APP_ENV, env.NODE_ENV].some(value => value && !['local', 'development', 'test'].includes(value))) {
    throw new Error('1688：仅允许连接本机开发库');
  }
  const batch = await downloadForSync(createReader(loadConfig()));
  const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER,
    password: env.DB_PASSWORD, database: env.DB_NAME, charset: 'utf8mb4', dateStrings: true });
  try {
    const report = await replaceSnapshot(db, batch, args[0] === '--apply');
    console.log(JSON.stringify(report));
  } finally { await db.end(); }
}

main().catch(error => {
  // 只报告受控的错误原因，不输出请求、SQL 或原始订单。
  const reason = /^(1688[： ]|连接 1688 |请检查 1688 )/.test(error.message) ? error.message : error.code || '配置或数据异常';
  console.error(`同步失败：${reason}`);
  process.exitCode = 1;
});
