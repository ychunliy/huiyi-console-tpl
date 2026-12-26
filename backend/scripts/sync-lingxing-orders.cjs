const path = require('node:path');
const { createHash } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const { loadConfig, createOrderReader } = require('../services/lingxing-client.service');
const { download, replaceSnapshot } = require('../services/lingxing-orders.service');

async function main() {
  const [command, file, ...rest] = process.argv.slice(2);
  const localBatch = command === '--import-local';
  const exportBatch = command === '--export';
  const importBatch = command === '--import' || localBatch;
  if ((exportBatch || importBatch) && (!file || file.startsWith('--'))) {
    throw new Error('请指定批次文件路径');
  }
  const args = exportBatch || importBatch ? rest : process.argv.slice(2);
  if (args.some(arg => !['--production', '--apply', '--verify'].includes(arg)) || new Set(args).size !== args.length) {
    throw new Error('批次用法：--export 文件，或 --import 文件 --production [--apply]');
  }
  const production = args.includes('--production');
  const apply = args.includes('--apply');
  const verify = args.includes('--verify');
  if (verify && (!importBatch || apply)) throw new Error('复核仅支持只读导入');
  if (exportBatch) {
    if (args.length) throw new Error('导出批次只接受文件路径');
    const batch = await download(createOrderReader(loadConfig()), undefined, { shippedOnly: true });
    // 领星页面已核实的原币记录仅在同店同单、付款状态和接口金额都相符时使用。
    const evidence = path.join(__dirname, '../lingxing-original-payments.local');
    const records = await readFile(evidence, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    });
    const originals = new Map(JSON.parse(records).map(record => [record.uniqueOrderNo, record]));
    for (const row of batch.rows) {
      if (row.platform !== 'shopify') continue;
      const raw = JSON.parse(row.raw_data);
      const record = originals.get(raw.order.uniqueOrderNo);
      if (!record || raw.originalPayment) continue;
      if (record.orderNo !== row.order_no || raw.order.paymentStatusName !== 'Paid' ||
          record.shopCurrency !== row.currency || record.shopAmount !== row.paid_amount ||
          !/^[A-Z]{3}$/.test(record.currency) || !/^\d{1,10}\.\d{2}$/.test(record.amount)) {
        throw new Error('Shopify 支付原币记录发生变化');
      }
      raw.originalPayment = { currency: record.currency, amount: record.amount, source: 'lingxing-sales-page' };
      row.raw_data = JSON.stringify(raw);
      row.currency = record.currency;
      row.total_amount = row.paid_amount = record.amount;
      row.freight_amount = row.discount_amount = null;
    }
    const payload = JSON.stringify(batch);
    const sha256 = createHash('sha256').update(payload).digest('hex');
    await writeFile(file, JSON.stringify({ sha256, payload }), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ range: batch.range,
      amazon: batch.rows.filter(row => row.platform === 'amazon').length,
      shopify: batch.rows.filter(row => row.platform === 'shopify').length,
      sha256 }));
    return;
  }
  if (production !== (command === '--import')) {
    throw new Error('正式同步请使用 --import 文件 --production');
  }
  if (production && process.env.APP_ENV !== 'production') {
    throw new Error('正式同步必须显式设置 APP_ENV=production');
  }
  require('../config/load-env');
  const env = process.env;
  if (!production && (!['127.0.0.1', 'localhost'].includes(env.DB_HOST) ||
    env.DB_NAME !== 'huiyi_test' || ['production', 'staging'].includes(env.APP_ENV))) {
    throw new Error('本机任务只允许连接本机 huiyi_test');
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
    const recentOnly = importBatch;
    const result = await replaceSnapshot(db, batch, apply, { recentOnly, verify });
    console.log(JSON.stringify(result));
  } finally { await db.end(); }
}

main().catch(error => {
  // 不打印数据库 SQL、请求参数或客户数据。
  console.error(error instanceof SyntaxError ? '批次文件格式无效' :
    error.code ? `同步失败：${error.code}` : error.message);
  process.exitCode = 1;
});
