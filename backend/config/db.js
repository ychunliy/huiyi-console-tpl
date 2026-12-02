// config/db.js
require('./load-env');
// 本地开发 / 独立脚本无环境变量时，兜底读取 backend/.env（不覆盖已有变量；
// 生产 PM2 在 ecosystem.config.js 中显式注入 DB_*，优先级更高）
if (!process.env.DB_USER) {
  try {
    const envText = require('fs').readFileSync(require('path').join(__dirname, '..', '.env'), 'utf8');
    for (const line of envText.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  } catch (_) { /* .env 不存在则走下方默认值 */ }
}

const mysql = require('mysql2');

const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'console-backend',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'console-backend',
    port: parseInt(process.env.DB_PORT || '3306'),
    connectionLimit: 20,
    waitForConnections: true,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    charset: 'utf8mb4',
    connectTimeout: 10000
});

const db = pool.promise();

// ===== 连接池心跳：每30秒 ping 一次，防止 MySQL 服务端断开空闲连接 =====
setInterval(async () => {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.ping();
  } catch (err) {
    console.error('💔 [DB] 心跳检测失败:', err.message);
  } finally {
    if (connection) connection.release();
  }
}, 30000);

pool.on('connection', () => {
    console.log('✅ [DB] 新连接已建立');
});

pool.on('acquire', (connection) => {
    console.log('📶 [DB] 连接已获取，线程ID:', connection.threadId);
});

pool.on('release', (connection) => {
    console.log('🔓 [DB] 连接已释放，线程ID:', connection.threadId);
});

pool.on('error', (err) => {
    console.error('❌ [DB] 连接池错误:', err.message);
    if (err.code === 'PROTOCOL_CONNECTION_LOST') {
        console.log('🔄 [DB] 检测到连接丢失，连接池将自动重建连接');
    }
});

process.on('SIGINT', async () => {
    console.log('🛑 [DB] 正在关闭连接池...');
    await pool.end();
    process.exit(0);
});

module.exports = db;
