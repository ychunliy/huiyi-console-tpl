const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { amountCents, money, windows90 } = require('../../backend/services/tmall-orders.service.cjs');
const { readTmallRows, buildTmallRows } = require('../../backend/services/order-import.service.js');
const downloadRoot = 'D:/下载';
const labels = { paid: ['买家已付款', '买家已付款，等待卖家发货'], shipped: ['卖家已发货，等待买家确认', '卖家已发货'] };

function check(ok, message) {
  if (!ok) throw new Error('校验失败：' + message);
}

async function parseReport(buffer, status, count, range, orders) {
  const rows = await readTmallRows(buffer);
  for (const row of rows) {
    check(typeof row.订单编号 === 'string' && /^\d{10,32}$/.test(row.订单编号.trim()), '订单编号格式异常');
    check(row.店铺名称?.trim().toLowerCase() === 'gr旗舰店', '店铺不符');
    check(labels[status].includes(row.订单状态?.replaceAll(',', '，')), '订单状态不符');
    check(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.订单创建时间) && row.订单创建时间 >= range.start && row.订单创建时间 < range.until, '创建时间不符');
    amountCents(row.买家实付金额);
    if (row.退款金额) amountCents(row.退款金额);
  }
  const batch = buildTmallRows(rows, '千牛', range.end);
  check(batch.length === count, '报表单量与查询结果不一致，请重试');
  for (const row of batch) {
    const id = row.order_no;
    const old = orders.get(id);
    const paidCents = amountCents(row.paid_amount);
    check(!old || (old.status === 'paid' && status === 'shipped' && old.created === row.order_time && old.paidCents === paidCents), '重复订单冲突');
    orders.set(id, { id, status, paidCents, created: row.order_time, payTime: row.pay_time,
      fulfillTime: row.fulfill_time, refundAmount: row.refund_amount, freight: row.freight_amount,
      quantity: row.item_count, items: row.raw_data.items, logisticsNo: row.logistics_no, logisticsCompany: row.logistics_company });
  }
}

// Only this fixed local writer is sent as code. Order fields travel separately over stdin.
async function remoteImport() {
  const db = require('./config/db');
  const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const connection = await db.getConnection();
  const [[lock]] = await connection.query("SELECT GET_LOCK('huiyi_tmall_orders', 0) AS acquired");
  if (lock.acquired !== 1) throw new Error('同步忙');
  const orders = new Map(input.orders.map(order => [order.id, order]));
  const summary = await saveSnapshot(connection, { ...input, orders }, 'gr旗舰店', cents => (cents / 100).toFixed(2));
  console.log('TMALL_RESULT=' + JSON.stringify(summary));
  connection.release();
  await db.end();
}

function upload(snapshot) {
  const writer = fs.readFileSync(path.join(__dirname, '../../backend/services/tmall-snapshot.cjs'), 'utf8');
  const program = `${writer}\n(${remoteImport.toString()})().then(()=>process.exit(0),()=>process.exit(1))`;
  const quotedProgram = "'" + program.replaceAll("'", "'\\''") + "'";
  const command = `cd /www/wwwroot/console-tpl/backend && APP_ENV=production node -e ${quotedProgram}`;
  const result = spawnSync('C:/Windows/System32/OpenSSH/ssh.exe', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=12', '-i', path.join(require('os').homedir(), '.ssh/huiyi_erp_ed25519'),
    'root@8.166.118.182', command], { input: JSON.stringify(snapshot), encoding: 'utf8', windowsHide: true, timeout: 180000 });
  const report = result.stdout?.match(/^TMALL_RESULT=(.+)$/m);
  check(result.status === 0 && report, '未收到 ERP 写入回执，请核对后重试');
  const summary = JSON.parse(report[1]);
  check(summary.paid + summary.shipped === snapshot.orders.length, 'ERP 回执单量不一致');
  return summary;
}

async function writeLocal(snapshot) {
  const db = require('../../backend/config/db');
  const { saveSnapshot } = require('../../backend/services/tmall-snapshot.cjs');
  check(['127.0.0.1', 'localhost', '::1'].includes(db.pool.config.connectionConfig.host), '请核对本地数据库地址');
  const connection = await db.getConnection();
  try {
    const [[lock]] = await connection.query("SELECT GET_LOCK('huiyi_tmall_orders', 0) AS acquired");
    check(Number(lock.acquired) === 1, '本地同步忙');
    const orders = new Map(snapshot.orders.map(order => [order.id, order]));
    return await saveSnapshot(connection, { ...snapshot, orders }, 'gr旗舰店', money);
  } finally {
    // Closing the dedicated connection also releases the MySQL named lock.
    connection.destroy();
  }
}

async function syncBoth(snapshot, local = writeLocal, online = upload) {
  const result = {};
  for (const [name, write] of [['local', local], ['online', online]]) {
    try {
      const summary = await write(snapshot);
      check(summary.paid + summary.shipped === snapshot.orders.length, '回执单量不一致');
      result[name] = { ok: true, removed: summary.removedFromView };
    } catch (error) {
      const reason = error.message.startsWith('校验失败：') || error.message.startsWith('天猫：')
        ? error.message : (error.code || '未收到写入回执');
      result[name] = { ok: false, reason };
    }
  }
  return result;
}

async function processBatch(request) {
  const now = Date.now();
  const { range } = windows90(now);
  check(['trial', 'apply'].includes(request.mode) && request.start === range.start && request.end === range.end, '日期或模式不符');
  const orders = new Map();
  for (const status of ['paid', 'shipped']) {
    const { file, count, clickedAt } = request[status];
    check(Number.isSafeInteger(count) && count >= 0, '缺少查询单量');
    if (!count) continue;
    check(typeof file === 'string' && /^ExportOrderList\d+(?: \(\d+\))?\.xlsx$/i.test(path.basename(file)) &&
      path.dirname(path.resolve(file)).toLowerCase() === path.resolve(downloadRoot).toLowerCase(), '请把 Chrome 默认下载位置设为 D:\\下载');
    const stat = fs.lstatSync(file);
    check(stat.isFile() && stat.size < 50_000_000 && Number.isSafeInteger(clickedAt) && clickedAt >= now - 3600000 &&
      clickedAt <= now && stat.mtimeMs >= clickedAt - 2000, '文件过期或异常');
    await parseReport(fs.readFileSync(file), status, count, range, orders);
  }
  check(orders.size, '两类都为零，请人工核实，ERP 已保留原数据');
  const list = [...orders.values()];
  const captured = request.captured ?? now;
  check(Number.isSafeInteger(captured) && captured <= now && captured >= now - 3600000, '批次时间异常');
  const asOf = new Date(captured + 28800000).toISOString().slice(0, 19).replace('T', ' ');
  check(list.every(order => order.created <= asOf), '订单创建时间异常');
  const paid = list.filter(order => order.status === 'paid').length;
  const summary = { paid, shipped: list.length - paid, amount: money(list.reduce((sum, order) => sum + order.paidCents, 0)) };
  if (request.mode === 'trial') return summary;
  const snapshot = { orders: list, range, asOf };
  const fingerprint = require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  check(!request.fingerprint || request.fingerprint === fingerprint, '重试时文件已变更，请重新同步');
  const targets = await syncBoth(snapshot);
  return { ...summary, ...targets, fingerprint, removedFromView: targets.online.removed ?? 0 };
}

function reply(message) {
  const data = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([header, data]), () => process.exit(0));
}

if (require.main === module) {
  console.log = console.error;
  if (process.argv[2] !== 'chrome-extension://hmniieehhbpanidhplabdflgbonbpeel/') process.exit(1);
  let data = Buffer.alloc(0);
  process.stdin.on('data', chunk => {
    data = Buffer.concat([data, chunk]);
    if (data.length < 4) return;
    const length = data.readUInt32LE();
    if (length > 16384 || data.length > length + 4) process.exit(1);
    if (data.length !== length + 4) return;
    process.stdin.pause();
    Promise.resolve().then(() => JSON.parse(data.subarray(4))).then(request => request.mode === 'ping' ? { ready: true } : processBatch(request))
      .then(reply, error => reply({ error: error.message.startsWith('校验失败') ? error.message : '无法核对千牛报表，请检查字段和金额' }));
  });
}
module.exports = { parseReport, processBatch, syncBoth };
