const { money } = require('../services/tmall-orders.service.cjs');
const writer = require('../services/tmall-snapshot.cjs');

function saveSnapshot(db, snapshot, seller) {
  return writer.saveSnapshot(db, snapshot, seller, money);
}

async function main(args) {
  if (args.length !== 1 || args[0] !== '--apply') throw new Error('用法：node --env-file=<私有配置文件> scripts/sync-tmall-orders.cjs --apply');
  const { loadConfig, readSnapshot } = require('../services/tmall-orders.service.cjs');
  const config = loadConfig();
  const db = require('../config/db');
  let connection;
  try {
    connection = await db.getConnection();
    const [[{ acquired }]] = await connection.query("SELECT GET_LOCK('huiyi_tmall_orders', 0) AS acquired");
    if (Number(acquired) !== 1) throw new Error('天猫：已有同步正在运行。');
    try {
      const snapshot = await readSnapshot(config);
      const summary = await saveSnapshot(connection, snapshot, config.seller.toLowerCase());
      console.log(JSON.stringify({ range: snapshot.range, asOf: snapshot.asOf, ...summary }));
    } finally {
      await connection.query("SELECT RELEASE_LOCK('huiyi_tmall_orders')");
    }
  } finally {
    connection?.release();
    await db.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0), error => {
    const code = /^[A-Z0-9_]+$/.test(error.code ?? '') ? error.code : null;
    console.error(code ? `天猫同步失败（${code}）。` : error.message);
    process.exit(1);
  });
}

module.exports = { saveSnapshot };
