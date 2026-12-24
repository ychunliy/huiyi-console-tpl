const { spawn } = require('node:child_process');
const mysql = require('../backend/node_modules/mysql2/promise');
const { SHOPS, SOURCE } = require('../backend/services/jushuitan-local-orders.service.cjs');
const increment = (obj, k) => obj[k] = (obj[k] || 0) + 1;
const money = cents => (cents / 100).toFixed(2);

async function main() {
  require('../backend/config/load-env');
  const { DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD } = process.env;
  if (!['127.0.0.1', 'localhost'].includes(DB_HOST) || DB_NAME !== 'huiyi_test') throw new Error('not test DB');
  const db = await mysql.createConnection({
    host: DB_HOST, port: Number(DB_PORT || 3306), database: DB_NAME, user: DB_USER, password: DB_PASSWORD, dateStrings: true,
  });
  const data = await new Promise((resolve, reject) => {
    const p = spawn(process.argv[2], [__dirname + '/jushuitan-export-audit.local.py', process.argv[3]], {
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONWARNINGS: 'ignore' }, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    p.stdout.on('data', chunk => chunks.push(chunk));
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) { reject(new Error('无法读取导出文件')); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(e); }
    });
  }).catch(async e => { await db.end(); throw e; });
  console.log(JSON.stringify({ ...data, orders: undefined }));
  try {
    for (const shop of SHOPS) {
      const book = new Map(Object.entries(data.orders[shop.shopId] || {}));
      const [local] = await db.execute(`SELECT order_no, online_order_no, order_time, order_status, currency, paid_amount, item_kind_count
        FROM orders WHERE platform=? AND order_time BETWEEN '2026-09-25 00:00:00' AND '2026-12-23 23:59:59'
        AND JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.source'))=?
        AND JSON_UNQUOTE(JSON_EXTRACT(raw_data,'$.shopId'))=?`, [shop.platform, SOURCE, String(shop.shopId)]);
      const saved = new Map(local.map(r => [r.order_no, r]));
      const exportByOnline = new Map();
      const report = { platform: shop.platform, exportOrders: book.size, local: saved.size, matched: 0, bookOnly: 0, localOnly: 0,
        timeMismatch: 0, onlineMismatch: 0, onlineOrderOnly: 0, onlinePartOfGroup: 0,
        onlineMismatchStatuses: {}, onlineShape: {}, shapeExamples: [], conflict: {}, statusPairs: {}, bookStatusUnmatched: {}, apiStatusUnmatched: {},
        bookOnlyExamples: [], localOnlyExamples: [], exportTotals: {}, mergedExportLinks: {},
        duplicateOrderRows: data.scope[shop.shopId]?.itemRows - book.size };
      report.amountSamples = Object.fromEntries(['465470','462987','462976'].filter(id => book.has(id)).map(id =>
        [id, book.get(id).map(([, status, paid, payable, , refund]) => ({ status, paid, payable, refund }))]));
      const orderCents = { paid: 0, payable: 0, refund: 0 };
      for (const [id, versions] of book) {
        const fields = ['time','status','paid','payable','online','refund','refundStatus'];
        const vals = fields.map((f, i) => {
          const unique = new Set(versions.map(v => v[i]));
          if (unique.size > 1) increment(report.conflict, f);
          return unique.size === 1 ? [...unique][0] : undefined;
        });
        for (const [f, i] of [['paid',2],['payable',3],['refund',5]]) {
          if (vals[i] != null) {
            orderCents[f] += Math.round(Number(vals[i]) * 100);
            increment(report.exportTotals, f + 'Present');
            if (Number(vals[i]) > 0) increment(report.exportTotals, f + 'Positive');
          }
        }
        for (const n of new Set((vals[4] || '').match(/\d{10,}/g) || [])) {
          if (!exportByOnline.has(n)) exportByOnline.set(n, []);
          exportByOnline.get(n).push({ internal: id, time: vals[0], status: vals[1], paid: vals[2], primary: vals[4].split(',')[0] === n });
        }
        const r = saved.get(id);
        if (!r) {
          report.bookOnly++;
          increment(report.bookStatusUnmatched, String(vals[1]));
          if (report.bookOnlyExamples.length < 5) report.bookOnlyExamples.push([id, vals[0], vals[1]]);
          continue;
        }
        report.matched++;
        if (vals[0] !== r.order_time) report.timeMismatch++;
        if ((vals[4] || null) !== r.online_order_no) {
          report.onlineMismatch++;
          increment(report.onlineMismatchStatuses, String(r.order_status));
          const exp = vals[4] || '', api = r.online_order_no || '';
          if (api && exp.split(',')[0] === api) increment(report.onlineShape, 'samePrimary');
          else if (api && exp.includes(api)) increment(report.onlineShape, 'exportContainsApi');
          const shape = v => v.replace(/\d+/g, m => 'D' + m.length).replace(/[A-Za-z]+/g, m => 'A' + m.length);
          if (report.shapeExamples.length < 5) report.shapeExamples.push([id, shape(exp), shape(api)]);
          increment(report.onlineShape, !exp ? 'exportBlank' : !api ? 'apiBlank' :
            exp.includes('*') ? 'exportMasked' : /^\d{16,}$/.test(exp) && api.slice(0, 15) === exp.slice(0, 15) ? 'first15Match' :
            exp === api.trim() ? 'trailingSpace' : /^\d+$/.test(exp) && /^\d+$/.test(api) ? 'bothNumeric' : 'other');
          const ids = v => (v || '').match(/\d{10,}/g)?.filter((s,i,a) => a.indexOf(s) === i).sort() || [];
          const a = ids(vals[4]), b = ids(r.online_order_no);
          if (a.length && a.join(',') === b.join(',')) report.onlineOrderOnly++;
          else if (a.length && a.every(s => b.includes(s))) report.onlinePartOfGroup++;
        }
        increment(report.statusPairs, vals[1] + ' / ' + r.order_status);
        saved.delete(id);
      }
      report.localOnly = saved.size;
      for (const r of saved.values()) {
        increment(report.apiStatusUnmatched, String(r.order_status));
        increment(report.apiStatusUnmatched, Number(r.item_kind_count) === 0 ? '零商品行' : '有商品行');
        if (report.localOnlyExamples.length < 5) report.localOnlyExamples.push([r.order_no, r.order_time, r.order_status]);
        if (r.order_status === 'Merged') {
          const linked = /^\d{10,}$/.test(r.online_order_no || '') ? exportByOnline.get(r.online_order_no) || [] : [];
          const mains = linked.filter(e => e.status !== '被合并');
          increment(report.mergedExportLinks, mains.length === 1 ? 'oneNonMerged' : mains.length > 1 ? 'multipleNonMerged' : 'noNonMerged');
          if (r.order_no === '461555') report.sampleMergedLinks = linked;
          if (mains.length !== 1) (report.ambiguousMergedLinks ??= []).push({ order: r.order_no, candidates: mains.map(e => ({ order: e.internal, status: e.status })) });
        }
      }
      report.exportTotals.sums = Object.fromEntries(Object.entries(orderCents).map(([k, v]) => [k, money(v)]));
      console.log(JSON.stringify(report));
    }
  } finally { await db.end(); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
