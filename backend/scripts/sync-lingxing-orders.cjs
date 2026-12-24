const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const { loadConfig, createOrderReader } = require('../services/lingxing-client.service');
const { download, replaceSnapshot } = require('../services/lingxing-orders.service');

async function main() {
  const [command, file, ...rest] = process.argv.slice(2);
  const exportBatch = command === '--export';
  const importBatch = command === '--import';
  if ((exportBatch || importBatch) && (!file || file.startsWith('--'))) {
    throw new Error('请指定批次文件路径');
  }
  const args = exportBatch || importBatch ? rest : process.argv.slice(2);
  if (args.some(arg => !['--production', '--apply'].includes(arg)) || new Set(args).size !== args.length) {
    throw new Error('批次用法：--export 文件，或 --import 文件 --production [--apply]');
  }
  const production = args.includes('--production');
  const apply = args.includes('--apply');
  if (exportBatch) {
    if (args.length) throw new Error('导出批次只接受文件路径');
    const batch = await download(createOrderReader(loadConfig()));
    const payload = JSON.stringify(batch);
    const sha256 = createHash('sha256').update(payload).digest('hex');
    await writeFile(file, JSON.stringify({ sha256, payload }), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ range: batch.range,
      amazon: batch.rows.filter(row => row.platform === 'amazon').length,
      shopify: batch.rows.filter(row => row.platform === 'shopify').length,
      sha256 }));
    return;
  }
  if (production !== importBatch) {
    throw new Error('正式同步请使用 --import 文件 --production');
  }
  if (production && process.env.APP_ENV !== 'production') {
    throw new Error('正式同步必须显式设置 APP_ENV=production');
  }
  require('../config/load-env');
  const env = process.env;
  if (!production && (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) ||
    !env.DB_NAME || ['production', 'staging'].includes(env.APP_ENV))) {
    throw new Error('本机任务只允许连接本地开发库');
  }
  let batch;
  if (importBatch) {
    const { sha256, payload } = JSON.parse(await readFile(file, 'utf8'));
    if (typeof payload !== 'string' || createHash('sha256').update(payload).digest('hex') !== sha256) {
      throw new Error('批次文件校验失败，请重新传输');
    }
    batch = JSON.parse(payload);
  } else {
    batch = await download(createOrderReader(loadConfig()));
  }
  const mysql = require('mysql2/promise');
  const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, charset: 'utf8mb4', dateStrings: true });
  try {
    const result = await replaceSnapshot(db, batch, apply, { recentOnly: production });
    console.log(JSON.stringify(result));
  } finally { await db.end(); }
}

main().catch(error => {
  // 不打印数据库 SQL、请求参数或客户数据。
  console.error(error instanceof SyntaxError ? '批次文件格式无效' :
    error.code ? `同步失败：${error.code}` : error.message);
  process.exitCode = 1;
});
