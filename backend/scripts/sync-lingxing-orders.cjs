const mysql = require('mysql2/promise');
const { loadConfig, createOrderReader } = require('../services/lingxing-client.service');
const { download, replaceSnapshot } = require('../services/lingxing-orders.service');

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--apply')) throw new Error('仅支持无参数预检或 --apply');
  require('../config/load-env');
  const env = process.env;
  if (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) || !env.DB_NAME || ['production','staging'].includes(env.APP_ENV)) {
    throw new Error('本机任务只允许连接本地开发库');
  }
  const batch = await download(createOrderReader(loadConfig()));
  const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, charset: 'utf8mb4', dateStrings: true });
  try {
    const result = await replaceSnapshot(db, batch, args[0] === '--apply');
    console.log(JSON.stringify(result));
  } finally { await db.end(); }
}

main().catch(error => {
  // 不打印数据库 SQL、请求参数或客户数据。
  console.error(error.code ? `同步失败：${error.code}` : error.message);
  process.exitCode = 1;
});
