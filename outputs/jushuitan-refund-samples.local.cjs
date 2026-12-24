const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const api = require('../backend/services/jushuitan-client.service.cjs');
const moneyFields = ['refund','freight','payment','seller_real_refund','buyer_receive_refund','receive_refund','urefund','buyer_apply_refund'];
const safeWord = v => typeof v === 'string' && /^(?:[A-Za-z_]{1,40}|[\p{Script=Han}]{1,12})$/u.test(v) ? v : null;
const amount = v => v != null && /^-?\d{1,10}(?:\.\d{1,6})?$/.test(String(v)) ? String(v) : null;
async function scan(auth, shopId, start, end, asOf = null) {
  const rows = new Map();
  let count;
  for (let page = 1; page <= 100; page++) {
    await sleep(400);
    const data = await api.probeRefundsForDay(auth, shopId, start, { end, page, pageSize: 50, asOf });
    if (!Array.isArray(data?.datas) || String(data.page_index) !== String(page) ||
      typeof data.has_next !== 'boolean' || !Number.isSafeInteger(data.data_count) ||
      data.data_count < 0 || (count != null && data.data_count !== count)) {
      throw new Error('聚水潭售后分页返回异常。');
    }
    count = data.data_count;
    for (const r of data.datas) {
      const id = api.recordId(r.as_id);
      if (!id || rows.has(id) || String(r.shop_id) !== String(shopId)) {
        throw new Error('聚水潭售后店铺或售后单号异常。');
      }
      rows.set(id, r);
    }
    if (!data.has_next && count === rows.size) return rows;
    if (!data.has_next || !data.datas.length || rows.size >= count) break;
  }
  throw new Error('聚水潭售后分页未读全。');
}
async function main() {
  process.loadEnvFile(path.join(__dirname, '../backend/.env.jushuitan.local'));
  const token = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'HuiyiERP', 'jushuitan-token.local'), 'utf8'));
  if (!(Date.parse(token.expires_at_utc) > Date.now())) throw new Error('聚水潭本机凭证已过期。');
  const auth = api.loadConfig({ ...process.env, JUSHUITAN_ACCESS_TOKEN: token.access_token });
  const shopId = 18765822;
  const full = process.argv.includes('--full');
  const fullRows = new Map();
  if (full) {
    const windows = api.last90Windows(Date.now());
    if (windows[0].start !== '2026-09-25' || windows.at(-1).end !== '2026-12-23') {
      throw new Error('聚水潭截图对账期与本次查询不一致。');
    }
    windows.push({ start: '2026-12-24', end: '2026-12-24', asOf: '17:06:02' });
    for (const { start, end, asOf } of windows) {
      for (const [id, row] of await scan(auth, shopId, start, end, asOf)) {
        if (fullRows.has(id)) throw new Error('聚水潭售后编号跨时间段重复。');
        fullRows.set(id, row);
      }
    }
  }
  for (const [id, day, start, end, afterSaleIds] of [
    ['462525', '2026-10-17', '2026-10-24', '2026-10-30', ['1380014645', '1380014605']],
    ['466158', '2026-12-13', '2026-12-12', '2026-12-18', ['1380015958']],
  ]) {
    const orders = await api.listOrdersForDay(auth, shopId, day);
    const row = orders.find(r => String(r.o_id) === id);
    if (!row) { console.log(id, '订单未找到'); continue; }
    console.log(id, '订单状态及退款标识', JSON.stringify({
      orderStatus: safeWord(row.status), currency: safeWord(row.currency),
      itemRefunds: (row.items || []).map(r => ({
        refundStatus: safeWord(r.refund_status), refund_id: api.recordId(r.refund_id), refund_qty: amount(r.refund_qty),
        keys: Object.keys(r).filter(k => /refund|amount|payment|price/i.test(k) && /^[a-z_]{1,40}$/.test(k)),
      })),
    }));
    try {
      const rows = full ? fullRows : await scan(auth, shopId, start, end);
      const onlineId = api.recordId(row.so_id);
      const matches = [...rows.values()].filter(r => afterSaleIds.includes(api.recordId(r.as_id)) ||
        api.recordId(r.o_id) === id || (onlineId && api.recordId(r.so_id) === onlineId));
      console.log(id, '按售后修改时间查询', JSON.stringify({
        start: full ? '2026-09-25' : start,
        end: full ? '2026-12-24 17:06:02' : end,
        rows: rows.size, matched: matches.map(r => ({
        as_id: api.recordId(r.as_id), o_id: api.recordId(r.o_id), type: safeWord(r.type), status: safeWord(r.status),
        shop_status: safeWord(r.shop_status), currency: safeWord(r.currency),
        modified: /^\d{4}-\d\d-\d\d [0-9:]{8}$/.test(r.modified) ? r.modified : null,
        ...Object.fromEntries(moneyFields.map(k => [k, amount(r[k])])),
      })) }));
    } catch (e) {
      console.error(id, /^聚水潭/.test(e.message) ? e.message : '售后查询失败');
      process.exitCode = 1;
    }
  }
}
main().catch(e => { console.error(/^聚水潭|^缺少或未完整配置 JUSHUITAN_/.test(e.message) ? e.message : '试查失败。'); process.exitCode = 1; });
