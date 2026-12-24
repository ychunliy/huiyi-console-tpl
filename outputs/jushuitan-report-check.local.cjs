const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const api = require('../backend/services/jushuitan-client.service.cjs');
const { SHOPS } = require('../backend/services/jushuitan-local-orders.service.cjs');
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const fields = ['refund', 'seller_real_refund', 'buyer_receive_refund', 'urefund', 'receive_refund'];
function cents(v) {
  const m = /^(\d{1,10})(?:\.(\d{1,2})0*)?$/.exec(String(v ?? ''));
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}
function one(rows, idx) {
  const v = new Set(rows.map(r => r[idx]));
  return v.size === 1 ? [...v][0] : undefined;
}
function currency(obj) {
  const v = String(obj.currency ?? '').trim().toUpperCase();
  return ['CNY','RMB','CNH','USD','HKD','JPY','EUR','GBP','AUD','CAD'].includes(v) ? v : (v ? 'other' : 'absent');
}
async function getRefunds(auth, shop, windows) {
  const out = new Map();
  for (const {start, end, asOf} of windows) {
    let count;
    let read = 0;
    for (let page = 1; page <= 100; page++) {
      await sleep(400);
      const data = await api.probeRefundsForDay(auth, shop.shopId, start, { end, page, pageSize: 50, asOf });
      const rows = data?.datas;
      if (!Array.isArray(rows) || String(data.page_index) !== String(page) || typeof data.has_next !== 'boolean'
        || !Number.isSafeInteger(data.data_count) || data.data_count < 0 || (count != null && count !== data.data_count)) {
        throw new Error('聚水潭售后分页或条数异常');
      }
      count = data.data_count;
      read += rows.length;
      for (const row of rows) {
        const id = api.recordId(row.as_id);
        if (!id || String(row.shop_id) !== String(shop.shopId) || out.has(id)) throw new Error('聚水潭售后店铺或售后单号异常');
        out.set(id, { id, order: api.recordId(row.o_id), online: typeof row.so_id === 'string' ? row.so_id : '',
          status: row.shop_status === 'SUCCESS' ? 'SUCCESS' : 'other', internal: String(row.status ?? ''),
          modifiedDay: typeof row.modified === 'string' ? row.modified.slice(0, 10) : null,
          currency: currency(row), ...Object.fromEntries(fields.map(f => [f, cents(row[f])])) });
      }
      if (!data.has_next && read === count) break;
      if (!data.has_next || read >= count || !rows.length || page === 100) throw new Error('聚水潭售后没有读全');
    }
  }
  return out;
}
async function main() {
  const { stdout } = await promisify(execFile)(process.argv[2], [path.join(__dirname, 'jushuitan-export-audit.local.py'), process.argv[3]],
    { env: { PYTHONIOENCODING: 'utf-8', PYTHONWARNINGS: 'ignore', SystemRoot: process.env.SystemRoot }, maxBuffer: 5*1024*1024, windowsHide: true });
  const book = JSON.parse(stdout);
  process.loadEnvFile(path.join(__dirname, '../backend/.env.jushuitan.local'));
  const token = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'HuiyiERP', 'jushuitan-token.local'), 'utf8'));
  if (!(Date.parse(token.expires_at_utc) > Date.now())) throw new Error('聚水潭本机凭证已过期。');
  const auth = api.loadConfig({ ...process.env, JUSHUITAN_ACCESS_TOKEN: token.access_token });
  const windows = api.last90Windows(Date.now());
  if (windows[0].start !== '2026-09-25' || windows.at(-1).end !== '2026-12-23') throw new Error('聚水潭对账日期已移出当前试拉窗口。');
  for (const shop of SHOPS) {
    if (process.argv[4] === '--douyin-refunds-only' && shop.platform !== 'douyin') continue;
    const sheet = new Map(Object.entries(book.orders[shop.shopId]));
    const orders = new Map();
    const stats = { platform: shop.platform, exported: sheet.size, paid: {}, orderCurrency: {}, paymentsCurrency: {},
      unverifiedPaidExamples: [], statuses: {}, refundExamples: [] };
    for (const {start, end} of process.argv[4] === '--douyin-refunds-only' ? [] : windows) {
      await sleep(400);
      for (const r of await api.listOrdersForWindow(auth, shop.shopId, start, end)) {
        const id = api.recordId(r.o_id);
        if (orders.has(id)) throw new Error('聚水潭订单跨分段重复');
        const amount = cents(r.paid_amount);
        orders.set(id, { id, amount, status: r.status, refundIds: [...new Set((r.items || [])
          .flatMap(i => typeof i.refund_id === 'string' ? i.refund_id.split(/[,;\s]+/) : [i.refund_id])
          .map(api.recordId).filter(Boolean))] });
        inc(stats.orderCurrency, currency(r));
        for (const p of r.pays || []) if (p) inc(stats.paymentsCurrency, currency(p));
        const match = sheet.get(id);
        if (!match) { inc(stats.statuses, r.status === 'Merged' ? 'apiOnlyMerged' : 'otherApiOnly'); continue; }
        const expected = cents(one(match, 2));
        if (amount == null || expected == null || amount !== expected) {
          inc(stats.paid,'mismatch');
          if (stats.unverifiedPaidExamples.length < 5) stats.unverifiedPaidExamples.push({id, amount, expected});
        } else {
          inc(stats.paid,'match');
          inc(stats.paid,'totalMatchedCents', amount);
          if (r.status === 'Merged') inc(stats.paid,'mergedMatchedCents', amount);
        }
      }
    }
    stats.orderApiRows = orders.size;
    stats.exportOnly = [...sheet.keys()].filter(k => !orders.has(k)).length;
    if (orders.size) console.log('已付', JSON.stringify(stats));
    try {
      const refunds = await getRefunds(auth, shop, windows);
      const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const todayRows = await getRefunds(auth, shop, [{ start: today, end: today, asOf: '17:06:02' }]);
      const todayCount = todayRows.size;
      for (const [id, row] of todayRows) {
        if (refunds.has(id)) throw new Error('聚水潭售后编号跨日期重复');
        refunds.set(id, row);
      }
      const byOrder = new Map();
      const ownersByOnline = new Map();
      const refsByOrder = new Map();
      const currencyCount = {};
      const successful = [...refunds.values()].filter(r => r.status === 'SUCCESS');
      for (const [id, rows] of sheet) for (const n of new Set((one(rows, 4) || '').match(/\d{10,}/g) || [])) {
        if (!ownersByOnline.has(n)) ownersByOnline.set(n, []);
        ownersByOnline.get(n).push(id);
        if (!refsByOrder.has(id)) refsByOrder.set(id, []);
        refsByOrder.get(id).push(n);
      }
      const ambiguous = { count: 0, outsideOrUnknown: 0 };
      for (const r of successful) {
        inc(currencyCount, r.currency);
        let id = r.order;
        if (!sheet.has(id)) {
          const refs = [...new Set((r.online.match(/\d{10,}/g) || []).flatMap(n => ownersByOnline.get(n) || []))];
          const parents = refs.filter(k => one(sheet.get(k), 1) !== '被合并');
          if (parents.length > 1) { ambiguous.count++; continue; }
          if (parents.length !== 1) { ambiguous.outsideOrUnknown++; continue; }
          id = parents[0];
        }
        if (!byOrder.has(id)) byOrder.set(id, []);
        byOrder.get(id).push(r);
      }
      const metric = {};
      const samples = [];
      for (const [id, rows] of sheet) {
        const expected = cents(one(rows, 5));
        const linked = byOrder.get(id) || [];
        for (const f of fields) {
          const vals = linked.map(r => r[f]);
          const gross = vals.some(v => v == null) ? null : vals.reduce((a,b) => a+b,0);
          const m = metric[f] ??= {};
          inc(m, expected == null ? 'missingExport' : gross == null ? 'missingApi' : expected === gross ? 'match' : 'mismatch');
          if (expected > 0 && expected === gross) inc(m, 'positiveMatch');
          if (expected > 0 && gross === 0) inc(m, 'positiveExportNoApi');
          if (f === 'refund' && expected !== gross) samples.push({id, expected, gross, found: linked.length,
            sameOnline: [...refunds.values()].filter(r => (r.online.match(/\d{10,}/g) || [])
              .some(ref => (refsByOrder.get(id) || []).includes(ref))).map(r => ({
                order: r.order, r: r.refund, success: r.status === 'SUCCESS', internal: /^(?:Confirmed|Cancelled|WaitConfirm|Finished|Merged|[0-9]{1,3})$/.test(r.internal) ? r.internal : 'other', day: r.modifiedDay,
              })) });
        }
      }
      const itemLinks = { verifiedAsId: 0, itemIdMissing: 0 };
      for (const r of orders.values()) for (const id of r.refundIds) inc(itemLinks, refunds.has(id) ? 'verifiedAsId' : 'itemIdMissing');
      console.log('售后', JSON.stringify({platform: shop.platform, rows: refunds.size, successful: successful.length, currencyCount,
        ambiguous, metric, samples, todayCount, itemLinks}));
    } catch (e) {
      console.error(shop.platform, /^聚水潭/.test(e.message) ? e.message : '售后核对中断');
      process.exitCode = 2;
    }
  }
}
main().catch(e => { console.error(/^(聚水潭|缺少或未完整配置 JUSHUITAN_)/.test(e.message) ? e.message : '读取文件或接口异常。'); process.exitCode = 1; });
