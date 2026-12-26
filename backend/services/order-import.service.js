/**
 * 订单导入服务
 * C 端：Shopify / 聚水潭 / 1688 / 天猫（自动识别平台）
 * B 端：金蝶「销售订单」月报 Excel
 *
 * 同时服务于：
 *   - 命令行脚本 scripts/import-orders.js、scripts/import-b2b-orders.js
 *   - 后台上传接口 POST /api/orders/import、POST /api/b2b-orders/import
 */
const path = require('path');
const ExcelJS = require('exceljs');
const XLSX = require('xlsx');
const db = require('../config/db');
const { isLingxingHeader, parseLingxingWorkbook, saveLingxingOrders } = require('./lingxing-excel.service');

// ---------- 通用工具 ----------
const EMPTY = (v) => (v === undefined || v === null || String(v).trim() === '' || String(v).trim() === '-' ? null : String(v).trim());

const num = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[¥$,\s]/g, '');
  if (s === '' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const dt = (v) => {
  const s = EMPTY(v);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 00:00:00`;
  return null;
};

const dOnly = (v) => {
  const s = EMPTY(v);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};

// 16位以上大整数转字符串防丢精度
const safeParse = (text) =>
  JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|(-?\b\d{16,}\b)/g, (m, str, big) => (str ? str : `"${big}"`)));

// CSV 解析（支持双引号包裹、内嵌逗号/引号）
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* skip */ }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const clean = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!clean.length) return [];
  const headers = clean[0].map((h) => h.trim());
  return clean.slice(1).map((r) => {
    const o = {};
    headers.forEach((h, idx) => { o[h] = r[idx] !== undefined ? r[idx] : ''; });
    return o;
  });
}

// ---------- 状态归一化 ----------
function statusCode(platform, status, extra = {}) {
  const s = String(status || '').trim();
  if (platform === 'shopify') {
    if (extra.cancelled) return 'cancelled';
    const fin = extra.financial, ful = extra.fulfillment;
    if (ful === 'FULFILLED') return extra.closed ? 'completed' : 'shipped';
    if (fin === 'PAID') return 'paid';
    if (fin === 'PENDING') return 'pending';
    if (fin === 'VOIDED' || fin === 'REFUNDED') return 'cancelled';
    return 'other';
  }
  if (!s || s === '-') return 'other';
  if (platform === 'tmall' && s === '买家已付款') return 'paid';
  if (/等待买家付款|待付款/.test(s)) return 'pending';
  if (/(等待卖家发货|待发货|等待发货)/.test(s)) return 'paid';
  if (/(等待买家收货|等待买家确认收货|卖家已发货)/.test(s) || s === '已发货') return 'shipped';
  if (/交易成功/.test(s)) return 'completed';
  if (/(交易取消|交易关闭|已取消|作废|取消)/.test(s)) return 'cancelled';
  return 'other';
}

// ---------- 各平台行构建（返回统一订单行） ----------

// Shopify：订单级 CSV + 明细 CSV
function buildShopifyRows(orders, lineRows, fileLabel, syncDate) {
  const itemsByOrder = {};
  for (const l of lineRows) {
    const no = EMPTY(l['订单号']);
    if (!no) continue;
    (itemsByOrder[no] = itemsByOrder[no] || []).push(l);
  }
  return orders
    .filter((o) => EMPTY(o['订单号']))
    .map((o) => {
      const no = o['订单号'].trim();
      const items = itemsByOrder[no] || [];
      return {
        platform: 'shopify',
        shop_name: 'GR Shopify 独立站',
        order_no: no,
        online_order_no: no,
        order_time: dt(o['创建时间']),
        pay_time: null,
        fulfill_time: dt(o['发货时间']),
        buyer_name: EMPTY(o['收件人']),
        buyer_account: null,
        province: null,
        item_count: items.reduce((s, i) => s + (num(i['数量']) || 0), 0),
        item_kind_count: items.length,
        currency: EMPTY(o['货币']) || 'USD',
        total_amount: num(o['订单总额']),
        paid_amount: num(o['订单总额']),
        freight_amount: num(o['运费']),
        discount_amount: num(o['折扣']),
        refund_amount: num(o['退款金额']) || 0,
        order_status: `${o['财务状态'] || '-'} / ${o['履约状态'] || '-'}`,
        status_code: statusCode('shopify', '', {
          cancelled: !!dt(o['取消时间']),
          financial: o['财务状态'],
          fulfillment: o['履约状态'],
          closed: !!dt(o['关闭时间']),
        }),
        is_counted: dt(o['取消时间']) ? 0 : 1,
        logistics_no: EMPTY(o['物流单号']),
        logistics_company: EMPTY(o['物流公司']),
        remark: EMPTY(o['折扣码']) ? `折扣码: ${o['折扣码']}` : null,
        raw_data: { source: 'shopify', file: fileLabel, order: o, items },
        sync_date: syncDate || null,
      };
    });
}

// 聚水潭：订单明细数组，按内部订单号聚合
function buildJushuitanRows(rows, fileLabel, syncDate) {
  const groups = new Map();
  for (const r of rows) {
    const key = String(r['内部订单号'] || '');
    if (!key || key === '-') continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const all = [];
  for (const [no, g] of groups) {
    const head = g[0];
    const status = String(head['状态'] || '');
    const counted = /^已发货$/.test(status) || /^待发货$/.test(status) || /^等待发货/.test(status);
    const firstOk = (fn) => {
      for (const r of g) { const v = fn(r); if (v !== null && v !== undefined && v !== '') return v; }
      return null;
    };
    all.push({
      platform: 'jushuitan',
      shop_name: EMPTY(head['店铺名称']),
      order_no: no,
      online_order_no: firstOk((r) => EMPTY(r['线上订单号'])),
      order_time: dt(head['下单时间']),
      pay_time: dt(head['付款日期']),
      fulfill_time: dt(firstOk((r) => EMPTY(r['发货日期']))),
      buyer_name: firstOk((r) => EMPTY(r['收货人'])) || firstOk((r) => EMPTY(r['买家帐号'])),
      buyer_account: EMPTY(head['买家帐号']),
      province: EMPTY(head['省份']),
      item_count: g.reduce((s, r) => s + (num(r['数量']) || 0), 0),
      item_kind_count: g.length,
      currency: 'CNY',
      total_amount: num(head['应付金额']),
      paid_amount: num(firstOk((r) => r['已付金额'] ?? null)) ?? num(head['应付金额']),
      freight_amount: num(head['运费']),
      discount_amount: null,
      refund_amount: num(firstOk((r) => r['订单退款金额'] ?? null)) || 0,
      order_status: status,
      status_code: statusCode('jushuitan', status),
      is_counted: counted ? 1 : 0,
      logistics_no: firstOk((r) => EMPTY(r['快递单号'])),
      logistics_company: firstOk((r) => EMPTY(r['快递公司'])),
      remark: firstOk((r) => EMPTY(r['买家留言'])) || firstOk((r) => EMPTY(r['订单备注'])),
      raw_data: {
        source: 'jushuitan',
        file: fileLabel,
        order: { ...head, 状态: status, 内部订单号: no },
        items: g.map((r) => ({
          款号: r['款号'], 商品编码: r['商品编码'], 规格颜色: r['颜色及规格'], 数量: r['数量'],
          商品金额: r['商品金额'], 买家实付: r['买家实付'], 卖家实收: r['卖家实收'],
          子订单编号: r['子订单编号'], 线上子订单编号: r['线上子订单编号'],
        })),
      },
      sync_date: syncDate || null,
    });
  }
  return all;
}

// 1688：明细级 CSV，按订单号聚合
function build1688Rows(rows, fileLabel, syncDate) {
  const groups = new Map();
  for (const r of rows) {
    const key = EMPTY(r['订单号']);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const all = [];
  for (const [no, g] of groups) {
    const head = g[0];
    const status = String(head['订单状态'] || '');
    const paidSum = g.reduce((s, r) => s + (num(r['行金额']) || 0), 0);
    all.push({
      platform: 'alibaba1688',
      shop_name: '硕为科技 1688',
      order_no: no,
      online_order_no: no,
      order_time: dt(head['下单时间']),
      pay_time: null,
      fulfill_time: null,
      buyer_name: EMPTY(head['收件人']),
      buyer_account: EMPTY(head['买家账号']),
      province: (EMPTY(head['收件地区']) || '').split(/\s+/)[0] || null,
      item_count: g.reduce((s, r) => s + (num(r['数量']) || 0), 0),
      item_kind_count: g.length,
      currency: 'CNY',
      total_amount: num(head['订单总额']),
      paid_amount: paidSum,
      freight_amount: num(head['运费']),
      discount_amount: num(head['折扣']),
      refund_amount: num(head['订单退款']) || 0,
      order_status: status,
      status_code: statusCode('alibaba1688', status),
      is_counted: /是/.test(String(head['是否计入业绩'] || '')) ? 1 : 0,
      logistics_no: null,
      logistics_company: null,
      remark: null,
      raw_data: {
        source: 'alibaba1688',
        file: fileLabel,
        order: head,
        items: g.map((r) => ({
          商品标题: r['商品标题'], 子订单号: r['子订单号'], 单价: r['单价'], 数量: r['数量'],
          行金额: r['行金额'], 行退款: r['行退款'],
        })),
      },
      sync_date: syncDate || null,
    });
  }
  return all;
}

// 天猫：明细级，按订单编号聚合
function buildTmallRows(dict, fileLabel, syncDate) {
  const groups = new Map();
  for (const r of dict) {
    const key = EMPTY(r['订单编号']);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const all = [];
  for (const [no, g] of groups) {
    const head = g[0];
    const status = String(head['订单状态'] || '');
    const firstOk = (fn) => {
      for (const r of g) { const v = fn(r); if (v !== null && v !== undefined && v !== '') return v; }
      return null;
    };
    all.push({
      platform: 'tmall',
      shop_name: EMPTY(head['店铺名称']) || 'GR旗舰店',
      order_no: no,
      online_order_no: no,
      order_time: dt(head['订单创建时间']),
      pay_time: dt(firstOk((r) => EMPTY(r['订单付款时间']))),
      fulfill_time: firstOk((r) => dt(r['发货时间'])),
      buyer_name: firstOk((r) => EMPTY(r['买家会员名'])),
      buyer_account: firstOk((r) => EMPTY(r['买家会员名'])),
      province: null,
      item_count: g.reduce((s, r) => s + (num(r['宝贝总数量']) || 0), 0),
      item_kind_count: g.length,
      currency: 'CNY',
      total_amount: num(head['买家应付货款']),
      paid_amount: num(head['买家实付金额']),
      freight_amount: num(head['买家应付邮费']),
      discount_amount: null,
      refund_amount: num(head['退款金额']) || 0,
      order_status: status,
      status_code: statusCode('tmall', status),
      is_counted: ['交易成功', '卖家已发货，等待买家确认', '等待买家确认收货'].includes(status) ? 1 : 0,
      logistics_no: firstOk((r) => EMPTY(r['物流单号'])),
      logistics_company: firstOk((r) => EMPTY(r['物流公司'])),
      remark: firstOk((r) => EMPTY(r['买家留言'])) || firstOk((r) => EMPTY(r['商家备注'])) || firstOk((r) => EMPTY(r['订单关闭原因'])),
      raw_data: {
        source: 'tmall',
        file: fileLabel,
        order: { 订单编号: no, 订单状态: status, 是否计入业绩: head['是否计入业绩'], 店铺名称: head['店铺名称'] },
        items: g.map((r) => ({
          商品标题: r['商品标题'], 商家编码: r['商家编码'], 数量: r['宝贝总数量'],
          实付: r['买家实付金额'], 退款: r['退款金额'],
        })),
      },
      sync_date: syncDate || dOnly(firstOk((r) => dt(r['订单付款时间']))) || dOnly(firstOk((r) => dt(r['订单创建时间']))),
    });
  }
  return all;
}

// ---------- C 端入库 ----------
const CEND_COLS = [
  'platform', 'shop_name', 'order_no', 'online_order_no', 'order_time', 'pay_time', 'fulfill_time',
  'buyer_name', 'buyer_account', 'province', 'item_count', 'item_kind_count', 'currency',
  'total_amount', 'paid_amount', 'freight_amount', 'discount_amount', 'refund_amount',
  'order_status', 'status_code', 'is_counted', 'logistics_no', 'logistics_company',
  'remark', 'raw_data', 'sync_date',
];

async function saveCendOrders(rows) {
  if (!rows.length) return 0;
  const CHUNK = 400; // 26 列 × 400 = 10400 个占位符，远低于上限
  const updateSet = CEND_COLS.filter((c) => c !== 'platform' && c !== 'order_no')
    .map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => `(${CEND_COLS.map(() => '?').join(',')})`).join(',');
    const args = [];
    for (const r of chunk) {
      for (const c of CEND_COLS) {
        let v = r[c];
        if (c === 'raw_data') v = v ? JSON.stringify(v) : null;
        args.push(v);
      }
    }
    await db.query(
      `INSERT INTO orders (\`${CEND_COLS.join('`, `')}\`) VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE ${updateSet}`,
      args
    );
  }
  return rows.length;
}

// ---------- B 端解析 / 入库 ----------
const b2bExcel = require('./b2b-excel.service');
const { ORDER_FIELDS: B2B_ORDER_FIELDS, ITEM_FIELDS: B2B_ITEM_FIELDS, parseB2bWorkbook } = b2bExcel;
const saveB2bOrders = (orders, sources) => b2bExcel.saveB2bOrders(db, orders, sources);

// ---------- 上传文件解析 ----------
const todayStr = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const inRange = (dateKey, range, today) => {
  if (!dateKey) return false;
  if (range === 'all') return true;
  if (range === 'today') return dateKey === today;
  if (range === 'month') return dateKey.slice(0, 7) === today.slice(0, 7);
  return true;
};

const cendOrderDate = (r) => dOnly(r.order_time) || dOnly(r.pay_time) || (r.sync_date ? String(r.sync_date).slice(0, 10) : null);

function detectCsvKind(rows) {
  if (!rows.length) return 'unknown';
  const h = new Set(Object.keys(rows[0]));
  if (h.has('内部订单号')) return 'jushuitan';
  if (h.has('财务状态') || h.has('履约状态') || h.has('取消时间')) return 'shopify-orders';
  if (h.has('子订单号') || h.has('行金额') || h.has('是否计入业绩') || h.has('订单状态')) return 'alibaba1688';
  if (h.has('SKU') || h.has('商品handle') || h.has('变体')) return 'shopify-lines';
  if (h.has('订单编号')) return 'tmall';
  if (h.has('订单号') && (h.has('商品标题') || h.has('商品名称') || h.has('数量'))) return 'shopify-lines';
  if (h.has('订单号')) return 'alibaba1688';
  return 'unknown';
}

function detectExcelKind(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const asText = (arr) => (arr || []).map((v) => String(v));
  const firstRows = XLSX.utils.sheet_to_json(ws, { header: 1, range: 0, blankrows: false });
  if (isLingxingHeader(firstRows[0])) return 'lingxing';
  const rows2 = XLSX.utils.sheet_to_json(ws, { header: 1, range: 1, blankrows: false });
  const header2 = asText(rows2[0]);
  if (header2.some((h) => h.includes('单据编号'))) return 'b2b';
  if (header2.some((h) => h.includes('订单编号'))) return 'tmall';
  const rows1 = XLSX.utils.sheet_to_json(ws, { header: 1, range: 0, blankrows: false });
  const header1 = asText(rows1[0]);
  if (header1.some((h) => h.includes('单据编号'))) return 'b2b';
  if (header1.some((h) => h.includes('订单编号'))) return 'tmall';
  return 'unknown';
}

async function readTmallRows(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const headers = [];
  ws.getRow(1).eachCell((cell, col) => { headers[col - 1] = String(cell.value ?? '').trim(); });
  const dict = [];
  ws.eachRow((row, idx) => {
    if (idx === 1) return;
    const vals = row.values.slice(1); // row.values[0] 为占位
    const o = {};
    headers.forEach((h, i) => { if (h) o[h] = vals[i] !== undefined ? vals[i] : ''; });
    dict.push(o);
  });
  return dict;
}

/**
 * 导入 C 端订单文件
 * @param {Array<{originalname:string, buffer:Buffer}>} files
 * @param {'today'|'month'|'all'} range
 */
async function importCendFiles(files, range = 'today') {
  const today = todayStr();
  const fileResults = [];
  const allRows = [];
  const shopifyOrderGroups = [];
  const shopifyLineRows = [];
  const fileHashes = new Set();
  const importWarnings = [];

  for (const f of files) {
    const name = f.originalname || '未命名文件';
    const ext = path.extname(name).toLowerCase();
    const item = { name, platform: null, count: 0, skipped: 0, error: null };
    let built = null;
    try {
      if (ext === '.json') {
        const payload = safeParse(f.buffer.toString('utf8'));
        if (!Array.isArray(payload.rows)) throw new Error('未找到 rows 数组，不是聚水潭订单文件');
        item.platform = 'jushuitan';
        built = buildJushuitanRows(payload.rows, name, today);
      } else if (ext === '.csv') {
        const rows = parseCSV(f.buffer.toString('utf8'));
        if (!rows.length) throw new Error('CSV 内容为空或格式不正确');
        const kind = detectCsvKind(rows);
        if (kind === 'shopify-orders') {
          item.platform = 'shopify';
          shopifyOrderGroups.push({ index: fileResults.length, name, rows });
        } else if (kind === 'shopify-lines') {
          item.platform = 'shopify';
          shopifyLineRows.push(...rows);
        } else if (kind === 'jushuitan') {
          item.platform = 'jushuitan';
          built = buildJushuitanRows(rows, name, today);
        } else if (kind === 'alibaba1688') {
          item.platform = 'alibaba1688';
          built = build1688Rows(rows, name, today);
        } else if (kind === 'tmall') {
          throw new Error('天猫订单请上传后台导出的 .xlsx 文件');
        } else {
          throw new Error('无法识别该 CSV 所属平台');
        }
      } else if (ext === '.xlsx' || ext === '.xls') {
        const kind = detectExcelKind(f.buffer);
        if (kind === 'b2b') throw new Error('这是 B 端月报，请到「B端订单」页面导入');
        if (kind === 'lingxing') {
          const parsed = parseLingxingWorkbook(f.buffer, name);
          item.platform = 'shopify';
          item.source = 'lingxing-excel';
          item.sourceLines = parsed.sourceLines;
          item.failed = parsed.errors.length;
          item.issues = [...parsed.errors, ...parsed.skipped];
          item.skippedLines = parsed.skipped.length;
          if (fileHashes.has(parsed.fileHash)) {
            item.duplicateFile = true;
            item.skipped = parsed.orders.length;
            built = [];
          } else {
            fileHashes.add(parsed.fileHash);
            built = parsed.orders;
          }
        } else {
          if (kind !== 'tmall') throw new Error('无法识别的 Excel，请上传受支持的领星多平台订单列表或天猫订单文件');
          item.platform = 'tmall';
          const dict = await readTmallRows(f.buffer);
          built = buildTmallRows(dict, name, today);
        }
      } else {
        throw new Error('仅支持 .csv / .json / .xlsx / .xls 文件');
      }
      if (built) {
        allRows.push(...built);
        item.count = built.length;
      }
    } catch (e) {
      item.error = e.message;
    }
    fileResults.push(item);
  }

  // Shopify 需要订单文件 + 明细文件配合，全部解析完后再聚合
  for (const g of shopifyOrderGroups) {
    const built = buildShopifyRows(g.rows, shopifyLineRows, g.name, today);
    allRows.push(...built);
    const item = fileResults[g.index];
    item.count = built.length;
    item.skipped = Math.max(g.rows.length - built.length, 0);
  }

  // 以文件内最新订单日期为基准（用户导入的常是昨日/上月数据，不能按服务器今天算）
  const allDates = allRows.map(cendOrderDate).filter(Boolean).sort();
  const refDate = allDates.length ? allDates[allDates.length - 1] : today;

  let kept = allRows;
  let skippedByRange = 0;
  let skippedNoDate = 0;
  if (range !== 'all') {
    kept = [];
    for (const r of allRows) {
      const d = cendOrderDate(r);
      if (!d) { skippedNoDate++; continue; }
      if (inRange(d, range, refDate)) kept.push(r);
      else skippedByRange++;
    }
  }

  const lingxingRows = kept.filter(row => row.raw_data?.source === 'lingxing-excel');
  const legacyRows = kept.filter(row => row.raw_data?.source !== 'lingxing-excel');
  // Avoid ambiguous writes from different formats/snapshots in the same request.
  if (lingxingRows.length && (legacyRows.length || fileResults.filter(file => file.source === 'lingxing-excel' && !file.duplicateFile && !file.error).length > 1)) {
    throw new Error('领星文件请一次只导入一份，不要与其他文件或其他格式同时导入');
  }
  let lingxingResult = null;
  if (lingxingRows.length) {
    const noGroups = new Map();
    for (const row of lingxingRows) noGroups.set(row.order_no, (noGroups.get(row.order_no) || 0) + 1);
    const collisions = lingxingRows.filter(row => noGroups.get(row.order_no) > 1);
    const safeRows = lingxingRows.filter(row => noGroups.get(row.order_no) === 1);
    lingxingResult = await saveLingxingOrders(db, safeRows);
    lingxingResult.skipped += collisions.length;
    lingxingResult.issues.push(...collisions.map(row => ({ orderNo: row.order_no, reason: '文件内不同店铺存在相同平台订单号，已跳过' })));
  }
  const legacySaved = await saveCendOrders(legacyRows);
  const saved = legacySaved + (lingxingResult ? lingxingResult.inserted + lingxingResult.updated + lingxingResult.unchanged : 0);
  if (fileResults.some(file => file.source === 'lingxing-excel')) {
    importWarnings.push('领星文件只同步 Shopify：按原 Shopify 口径，将明细“订单金额”合计同时写入订单金额和实付金额，以文件有效值（含0）更新已有金额和币种。币种读取单元格格式，$ 按 USD 处理；缺失或异常金额、文件未提供的退款数据保留原值。');
    importWarnings.push('以本次导入文件的有效字段更新订单，未包含的订单保留；缺失字段保留原值。下单、发货时间沿用原导入规则，不做时区换算。文件未提供业绩标记，已有值保留，新订单暂不计入业绩。');
  }

  const byPlatform = {};
  for (const r of kept) byPlatform[r.platform] = (byPlatform[r.platform] || 0) + 1;
  if (lingxingResult) byPlatform.shopify = saved;

  return {
    range,
    refDate,
    total: saved,
    saved,
    skippedByRange,
    skippedNoDate,
    byPlatform,
    files: fileResults,
    ...(fileResults.some(file => file.source === 'lingxing-excel') ? {
      inserted: lingxingResult?.inserted || 0,
      updated: lingxingResult?.updated || 0,
      unchanged: lingxingResult?.unchanged || 0,
      financialFilled: lingxingResult?.financialFilled || 0,
      skipped: (lingxingResult?.skipped || 0) + fileResults.reduce((sum, file) => sum + (file.duplicateFile ? file.skipped : 0), 0),
      failed: fileResults.reduce((sum, file) => sum + (file.failed || 0) + (file.error ? 1 : 0), 0),
      issues: [...fileResults.flatMap(file => file.issues || []), ...(lingxingResult?.issues || [])],
      warnings: importWarnings,
    } : {}),
  };
}

/**
 * 导入 B 端订单文件（金蝶销售订单月报 Excel）
 * @param {Array<{originalname:string, buffer:Buffer}>} files
 * @param {'today'|'month'|'all'} range
 */
async function importB2bFiles(files, range = 'all') {
  const today = todayStr();
  const fileResults = [];
  const perFile = [];
  const collected = [];

  for (const f of files) {
    const name = f.originalname || '未命名文件';
    const ext = path.extname(name).toLowerCase();
    const item = { name, count: 0, skipped: 0, error: null };
    try {
      if (ext !== '.xlsx' && ext !== '.xls') throw new Error('B 端仅支持 Excel（.xlsx / .xls）');
      const kind = detectExcelKind(f.buffer);
      if (kind !== 'b2b') throw new Error('未找到「单据编号行」表头，不是金蝶销售订单月报');
      const orders = parseB2bWorkbook(f.buffer, name);
      perFile.push({ item, orders, source: { hash: require('node:crypto').createHash('sha256').update(f.buffer).digest('hex'), fileName: name, metadata: orders.source } });
      collected.push(...orders);
    } catch (e) {
      item.error = e.message;
    }
    fileResults.push(item);
  }

  // 以文件内最新业务日期为基准（月报常在次月导入）
  const allDates = collected.map((o) => o.biz_date).filter(Boolean).sort();
  const refDate = allDates.length ? allDates[allDates.length - 1] : today;

  for (const { item, orders } of perFile) {
    const kept = range === 'all' ? orders : orders.filter((o) => inRange(o.biz_date, range, refDate));
    item.count = kept.length;
    item.skipped = orders.length - kept.length;
  }

  // 同一单据编号以最后一个文件为准
  const filtered = range === 'all' ? collected : collected.filter((o) => inRange(o.biz_date, range, refDate));
  const map = new Map();
  for (const o of filtered) map.set(o.order_no, o);
  const orders = [...map.values()];

  const sources = perFile.map(file => file.source);
  const items = await saveB2bOrders(orders, sources);
  const amount = b2bExcel.decimalSum(orders.map(o => o.total_amount));

  return { range, refDate, orders: orders.length, items, amount, files: fileResults,
    columns: b2bExcel.COLUMNS, quantity: b2bExcel.decimalSum(orders.map(o => o.item_count)),
    orderProfit: b2bExcel.decimalSum(orders.map(o => o.order_profit)),
    sourceRows: sources.reduce((n, s) => n + s.metadata.sheets.reduce((sum, sheet) => sum + sheet.rows, 0), 0),
    warnings: fileResults.some(f => f.error) ? ['部分文件未导入，请查看文件错误'] : []
  };
}

module.exports = {
  // 通用
  EMPTY, num, dt, dOnly, parseCSV, statusCode,
  // 平台行构建（CLI 复用）
  buildShopifyRows, buildJushuitanRows, build1688Rows, buildTmallRows, readTmallRows,
  saveCendOrders, CEND_COLS,
  // B 端
  parseB2bWorkbook, saveB2bOrders, B2B_ORDER_FIELDS, B2B_ITEM_FIELDS,
  // 上传导入
  importCendFiles, importB2bFiles,
};
