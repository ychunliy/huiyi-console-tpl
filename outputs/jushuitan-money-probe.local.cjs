const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, listOrdersForDay, probeRefundsForDay } = require('../backend/services/jushuitan-client.service.cjs');
const has = (v) => v !== null && v !== undefined && v !== '';
const numeric = v => has(v) && /^-?\d+(\.\d+)?$/.test(String(v)) ? String(v) : null;
const currency = v => typeof v === 'string' && /^[a-z]{3}$/i.test(v.trim()) ? v.trim().toUpperCase() : null;

async function main() {
  process.loadEnvFile(path.join(__dirname, '../backend/.env.jushuitan.local'));
  const token = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'HuiyiERP', 'jushuitan-token.local'), 'utf8'));
  if (!(Date.parse(token.expires_at_utc) > Date.now())) throw new Error('聚水潭本机凭证已过期。');
  const auth = loadConfig({ ...process.env, JUSHUITAN_ACCESS_TOKEN: token.access_token });
  const samples = [
    { name: '京东', shopId: 18861567, day: '2026-11-29', ids: ['465470'], refundDay: '2026-11-29' },
    { name: '抖音', shopId: 18765822, day: '2026-10-23', ids: ['462976', '462987'], refundDay: '2026-10-30' },
  ];
  for (const s of samples) {
    try {
      const orders = await listOrdersForDay(auth, s.shopId, s.day);
      const selected = orders.filter(r => s.ids.includes(String(r.o_id)));
      console.log(s.name, JSON.stringify({
        dayRows: orders.length, withPaidAmount: orders.filter(r => numeric(r.paid_amount) !== null).length,
        withOrderCurrency: orders.filter(r => currency(r.currency) !== null).length,
        selected: selected.map(r => ({ id: String(r.o_id), paid_amount: numeric(r.paid_amount), pay_amount: numeric(r.pay_amount),
          buyer_paid_amount: numeric(r.buyer_paid_amount), currency: currency(r.currency),
          payments: Array.isArray(r.pays) ? r.pays.length : null,
          refundFields: Object.keys(r).filter(k => /refund|currency/i.test(k)),
          itemRefundFields: [...new Set((r.items || []).flatMap(i => Object.keys(i).filter(k => /refund|currency/i.test(k))))] })),
      }));
    } catch (e) { console.log(s.name, /^聚水潭/.test(e.message) ? e.message : '订单探测失败'); }
    try {
      const data = await probeRefundsForDay(auth, s.shopId, s.refundDay);
      const page = data?.datas ?? (data?.data_count === 0 ? [] : null);
      if (!Array.isArray(page)) { console.log(s.name, '退款查询返回结构未确认'); continue; }
      const rows = page.filter(r => String(r.shop_id) === String(s.shopId));
      console.log(s.name, JSON.stringify({ refundPageRows: page.length, sameShop: rows.length,
        hasMore: data.has_next === true, withRefund: rows.filter(r => numeric(r.refund) !== null).length,
        withSuccess: rows.filter(r => r.shop_status === 'SUCCESS').length,
        dataKeys: Object.keys(data).filter(k => /^[a-z_]{1,40}$/.test(k)),
        keys: [...new Set(rows.flatMap(r => Object.keys(r).filter(k => /^(?:as_id|o_id|so_id|.*refund.*|.*status.*|.*currency.*|freight|payment|modified|type|items|.*date.*)$/i.test(k))))] }));
    } catch (e) { console.log(s.name, /^聚水潭/.test(e.message) ? e.message : '退款探测失败'); }
  }
}
main().catch(e => { console.error(/^聚水潭|^缺少或未完整配置 JUSHUITAN_/.test(e.message) ? e.message : '本地配置或接口格式异常。'); process.exitCode = 1; });
