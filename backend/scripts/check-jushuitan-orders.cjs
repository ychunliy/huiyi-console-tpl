const { setTimeout: sleep } = require('node:timers/promises');
const { loadConfig, listOrdersForWindow, last90Windows, recordId } = require('../services/jushuitan-client.service.cjs');

const targets = [
  { name: '京东 · GR官方旗舰店', shopId: 18861567 },
  { name: '抖音 · GR摩托车装备旗舰店', shopId: 18765822 },
];
const excludedPaymentStatus = new Set(['cancelled', 'deleted', 'replace', 'reset', 'reserve']);
const scale = 1_000_000n;

function amountUnits(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  if (typeof raw === 'number' && (!Number.isFinite(raw) || Math.abs(raw) >= 1e9)) return null;
  const m = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(String(raw).trim());
  return m ? BigInt(m[1]) * scale + BigInt((m[2] ?? '').padEnd(6, '0')) : null;
}

function displayAmount(amount) {
  const fraction = String(amount % scale).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${amount / scale}.${fraction}`;
}

function currencyCode(raw) {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  // Only short code-shaped values are allowed into terminal output.
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function summarizeOrders(orders) {
  const onlineReferences = new Set();
  const payments = new Map();
  let incomplete = 0;
  let duplicate = 0;
  let splitOrMerged = 0;
  const diagnostics = {
    noPayments: 0, noEligiblePayment: 0, missingCurrency: 0, currencyConflict: 0,
    badAmount: 0, badId: 0, unknownPayFlag: 0,
  };
  for (const row of orders) {
    const online = typeof row.so_id === 'string' ? row.so_id.trim() : recordId(row.so_id);
    if (online) onlineReferences.add(online);
    if (row.is_merge === true || row.is_split === true || ['Merged', 'Split'].includes(row.status)) splitOrMerged++;

    let accepted = 0;
    let uncertain = false;
    let eligible = 0;
    const orderCurrency = currencyCode(row.currency);
    const entries = Array.isArray(row.pays) ? row.pays : [];
    const issues = new Set();
    if (!entries.length) issues.add('noPayments');
    for (const payment of entries) {
      const status = typeof payment?.status === 'string' ? payment.status.trim().toLowerCase() : '';
      if (payment?.is_order_pay === false || String(payment?.pay_type) === '-1' || excludedPaymentStatus.has(status)) continue;
      eligible++;
      const id = recordId(payment?.pay_id);
      const amount = amountUnits(payment?.amount);
      const payCurrency = currencyCode(payment?.currency);
      const currency = payCurrency ?? orderCurrency;
      const invalidCurrency = payment?.currency != null && payment.currency !== '' && !payCurrency;
      const currencyConflict = invalidCurrency || (orderCurrency && payCurrency && orderCurrency !== payCurrency);
      if (!currency) issues.add('missingCurrency');
      if (currencyConflict) issues.add('currencyConflict');
      if (amount === null) issues.add('badAmount');
      if (!id) issues.add('badId');
      if (payment?.is_order_pay !== true) issues.add('unknownPayFlag');
      if (payment?.is_order_pay !== true || !id || amount === null || !currency || currencyConflict) {
        uncertain = true;
        if (id) payments.set(id, { conflict: true });
        continue;
      }
      accepted++;
      const previous = payments.get(id);
      if (!previous) payments.set(id, { currency, amount });
      else if (!previous.conflict && previous.currency === currency && previous.amount === amount) duplicate++;
      else payments.set(id, { conflict: true });
    }
    if (entries.length && !eligible) issues.add('noEligiblePayment');
    for (const issue of issues) diagnostics[issue]++;
    if (!accepted || uncertain) incomplete++;
  }

  let excludedPaymentIds = 0;
  const money = new Map();
  for (const payment of payments.values()) {
    if (payment.conflict) { excludedPaymentIds++; continue; }
    const current = money.get(payment.currency) ?? { amount: 0n, count: 0 };
    current.amount += payment.amount;
    current.count++;
    money.set(payment.currency, current);
  }
  return {
    rows: orders.length, onlineReferences: onlineReferences.size, splitOrMerged, incomplete, duplicate, excludedPaymentIds, diagnostics,
    money: [...money].sort(([a], [b]) => a.localeCompare(b)).map(
      ([currency, { amount, count }]) => ({ currency, amount: displayAmount(amount), count }),
    ),
  };
}

async function readOrderWindows(config, shopId, windows, {
  anchorNow = Date.now(), query = listOrdersForWindow, delay = sleep, progress = () => {},
} = {}) {
  const orders = [];
  const seen = new Set();
  for (const [i, { start, end }] of windows.entries()) {
    if (i > 0) await delay(350);
    try {
      for (const row of await query(config, shopId, start, end, { anchorNow })) {
        const id = recordId(row.o_id);
        if (!id || seen.has(id)) throw new Error('订单内部单号缺失或跨段重复。');
        seen.add(id);
        // Do not retain the API's recipient details or other unused fields across windows.
        const { so_id, is_merge, is_split, status, currency, pays } = row;
        orders.push({
          so_id, is_merge, is_split, status, currency,
          pays: Array.isArray(pays) ? pays.map((p) => ({
            pay_id: p?.pay_id, is_order_pay: p?.is_order_pay, pay_type: p?.pay_type,
            status: p?.status, amount: p?.amount, currency: p?.currency,
          })) : [],
        });
      }
    } catch (error) {
      throw new Error(`第 ${i + 1}/${windows.length} 段（${start} 至 ${end}）未通过：${error.message} 不输出该店全期汇总。`);
    }
    progress(i + 1, windows.length);
  }
  return orders;
}

async function main(day, env = process.env) {
  const config = loadConfig(env);
  const anchorNow = Date.now();
  const windows = day === '--last-90-days' ? last90Windows(anchorNow) : [{ start: day, end: day }];
  const from = windows[0].start;
  const to = windows.at(-1).end;
  const range = from === to ? from : `${from} 至 ${to}`;
  console.log(`北京时间下单日期：${range}（${windows.length} 段）。`);
  let complete = 0;
  let failed = false;
  for (const [i, { name, shopId }] of targets.entries()) {
    if (i > 0) await sleep(350);
    console.log(`\n${name}（${shopId}）`);
    try {
      const orders = await readOrderWindows(config, shopId, windows, {
        anchorNow,
        progress: (done, total) => {
          if (done < total && done % 4 === 0) console.log(`已完成 ${done}/${total} 段。`);
        },
      });
      const summary = summarizeOrders(orders);
      complete++;
      console.log(`ERP 订单 ${summary.rows} 条，线上单号字段去重后 ${summary.onlineReferences} 个，拆合单标记 ${summary.splitOrMerged} 条。`);
      if (!summary.rows) {
        console.log('该店在所选日期范围内接口返回 0 条；尚未与平台后台核对。');
        continue;
      }
      console.log(`实付字段缺失或无法确认：${summary.incomplete} 条 ERP 订单；重复支付明细：${summary.duplicate} 条；资料不全或有冲突而未计入的支付 ID：${summary.excludedPaymentIds} 个。`);
      const { diagnostics: d } = summary;
      if (summary.incomplete) {
        console.log(`按订单诊断（同一单可能有多项）：未返回支付明细 ${d.noPayments}，无符合条件的支付 ${d.noEligiblePayment}，币种未提供或无法识别 ${d.missingCurrency}，币种无效或冲突 ${d.currencyConflict}，金额缺失或无效 ${d.badAmount}，支付 ID 缺失或无效 ${d.badId}，支付标记未确认 ${d.unknownPayFlag}。`);
      }
      if (!summary.money.length) console.log('没有可确认可汇总的支付明细，金额不按 0 处理。');
      for (const { currency, amount, count } of summary.money) {
        console.log(`可汇总实付明细（未与平台对账）：${currency} ${amount}，${count} 条。`);
      }
    } catch (error) {
      console.error(error.message);
      failed = true;
    }
  }
  console.log(`\n查询完成：${complete}/${targets.length} 家店。只查订单，不查退款和天猫、不写数据库、不改定时任务。`);
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv[2] ?? '').catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { summarizeOrders, readOrderWindows };
