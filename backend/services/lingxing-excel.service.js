// 领星「多平台订单列表」：每行一条商品明细，不能按订单金额重复累加入账。
const XLSX = require('xlsx');
const crypto = require('node:crypto');

const REQUIRED_HEADERS = ['平台订单号', '系统订单号', '店铺', '平台', '下单时间', '数量', '订单状态'];
const text = value => value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim();
const beijingDate = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const stableJson = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const canonicalShop = shop => ['grxplore', 'gr shopify 独立站'].includes(String(shop || '').trim().toLowerCase())
  ? 'grxplore' : String(shop || '').trim().toLowerCase();

function isLingxingHeader(row) {
  const headers = new Set((row || []).map(value => String(value).trim()));
  return REQUIRED_HEADERS.every(header => headers.has(header));
}

function dateTime(value) {
  const source = text(value);
  if (!source) return null;
  // 与原导入的 dt 一致：保留日期和钟点，不做时区换算。
  const match = source.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  if (match) return `${match[1]} ${match[2]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(source)) return `${source} 00:00:00`;
  return null;
}

function statusCode(value) {
  const parts = String(value || '').toLowerCase().split(/\s*\/\s*/);
  if (parts.some(part => ['refunded', 'voided', 'cancelled', 'canceled'].includes(part))) return 'cancelled';
  if (parts.includes('partial')) return 'other';
  if (parts.includes('fulfilled')) return 'shipped';
  if (parts.includes('paid') || parts.includes('partially_refunded')) return 'paid';
  if (parts.includes('pending') || parts.includes('unpaid')) return 'pending';
  return 'other';
}

// Financial mapping applies only to Lingxing Excel. The legacy CSV builders are untouched.
function readFinancials(lines, formats) {
  const currencies = new Set();
  let cents = 0;
  for (const row of lines) {
    const value = row['订单金额'];
    if (text(value) === null || !Number.isFinite(Number(value))) return { issue: '缺少有效的订单金额，金额待补充' };
    const amount = Number(value);
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001) return { issue: '金额精度异常，金额待核对' };
    const format = formats.get(row) || '';
    const detected = [
      /€|EUR/i.test(format) && 'EUR',
      /£|￡|GBP/i.test(format) && 'GBP',
      /\$|USD/i.test(format) && 'USD',
    ].filter(Boolean);
    if (detected.length !== 1 || /(?:CAD|AUD|NZD|HKD|SGD)/i.test(format)) return { issue: '币种格式不明确，金额待核对' };
    currencies.add(detected[0]);
    cents += Math.round(amount * 100);
  }
  if (currencies.size !== 1) return { issue: '同一订单存在不同币种，金额待核对' };
  if (!Number.isSafeInteger(cents) || Math.abs(cents) >= 1e12) return { issue: '订单汇总金额超出数据库范围' };
  if (cents < 0) return { issue: '订单金额合计为负数，可能涉及退款调整，保留原值并待核对' };
  // The exported value is already a line total, not a unit price; never multiply by quantity.
  const amount = (cents / 100).toFixed(2);
  return { currency: [...currencies][0], total_amount: amount, paid_amount: amount };
}

function parseLingxingWorkbook(buffer, filename) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false, cellNF: true });
  if (workbook.SheetNames.length !== 1) throw new Error('领星订单文件应为单个工作表，请分别导出并上传');
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true, raw: true });
  if (!isLingxingHeader(matrix[0])) throw new Error('未找到领星多平台订单列表表头');
  const headers = matrix[0].map(value => String(value).trim());
  if (new Set(headers).size !== headers.length) throw new Error('表头重复，不能安全匹配字段');
  const groups = new Map();
  const formats = new WeakMap();
  const errors = [];
  const skipped = [];
  for (const [index, values] of matrix.slice(1).entries()) {
    if (!values.some(value => text(value) !== null)) continue;
    const row = Object.fromEntries(headers.map((header, i) => [header, values[i] ?? '']));
    const amountCell = sheet[XLSX.utils.encode_cell({ r: XLSX.utils.decode_range(sheet['!ref']).s.r + index + 1, c: headers.indexOf('订单金额') })];
    formats.set(row, amountCell?.z || '');
    const platform = text(row['平台']);
    if (platform?.toLowerCase() !== 'shopify') {
      skipped.push({ row: index + 2, reason: '领星导入当前仅支持 Shopify，其他平台明细未写入' });
      continue;
    }
    const number = text(row['平台订单号']);
    const shop = text(row['店铺']);
    if (typeof row['平台订单号'] === 'number' && !Number.isSafeInteger(row['平台订单号'])) {
      throw new Error('平台订单号在 Excel 中已丢失精度，请导出为文本');
    }
    if (!number || !shop) { errors.push({ row: index + 2, reason: '缺少平台订单号或店铺，整份文件拒绝导入' }); continue; }
    const key = JSON.stringify(['shopify', canonicalShop(shop), number]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  // Missing keys could hide a line of a valid order: reject rather than undercount it.
  if (errors.length) throw new Error(errors[0].reason);
  const orders = [];
  for (const lines of groups.values()) {
    const first = lines[0];
    const number = text(first['平台订单号']);
    try {
      if (number.length > 64) throw new Error('平台订单号超过64个字符');
      for (const key of ['系统订单号', '下单时间', '订单状态', '店铺']) {
        if (new Set(lines.map(row => text(row[key]))).size !== 1) throw new Error(`${key}在同一订单内不一致`);
      }
      if (!text(first['订单状态'])) throw new Error('缺少订单状态');
      if (typeof first['系统订单号'] === 'number' && !Number.isSafeInteger(first['系统订单号'])) throw new Error('系统订单号在 Excel 中已丢失精度，请导出为文本');
      const quantities = lines.map(row => text(row['数量']) === null ? NaN : Number(row['数量']));
      if (quantities.some(q => !Number.isSafeInteger(q) || q < 0)) throw new Error('商品数量必须是非负整数');
      const itemCount = quantities.reduce((sum, quantity) => sum + quantity, 0);
      if (itemCount > 2147483647) throw new Error('商品总数量超过数据库范围');
      const orderTime = dateTime(first['下单时间']);
      if (!orderTime) throw new Error('缺少下单时间');
      const shipments = lines.map(row => dateTime(row['发货时间'])).filter(Boolean).sort();
      const pick = key => lines.map(row => text(row[key])).find(Boolean) || null;
      const finances = readFinancials(lines, formats);
      const order = {
        platform: 'shopify', order_no: number, shop_name: text(first['店铺']),
        order_time: orderTime, buyer_name: pick('收件人') || pick('买家姓名'),
        buyer_account: pick('买家ID') || pick('买家邮箱'), province: pick('省/州'),
        item_count: itemCount, item_kind_count: lines.length,
        order_status: text(first['订单状态']), status_code: statusCode(first['订单状态']),
        remark: pick('买家留言')?.slice(0, 512), sync_date: beijingDate(),
        raw_data: {
          source: 'lingxing-excel', file: filename,
          order: Object.fromEntries(['平台订单号', '系统订单号', '店铺', '平台', '订单状态', '发货状态', '买家姓名', '买家ID', '买家邮箱', '下单时间', '收件人', '国家/地区', '省/州', '城市', '买家留言'].map(header => [header, first[header]])),
          items: lines,
          lingxing: {
            shop: text(first['店铺']), systemOrderNo: text(first['系统订单号']),
            financialFieldsPending: !!finances.issue,
            financialIssue: finances.issue,
            amountBasis: 'legacy-shopify-order-total',
            dollarCurrencyAssumption: finances.currency === 'USD' ? 'USD（按原 Shopify 默认口径）' : undefined,
          },
        },
      };
      if (!finances.issue) Object.assign(order, finances);
      if (shipments.length) order.fulfill_time = shipments[shipments.length - 1];
      orders.push(Object.fromEntries(Object.entries(order).filter(([, value]) => value !== null && value !== undefined)));
    } catch (error) { errors.push({ orderNo: number, reason: error.message }); }
  }
  return { orders, errors, skipped, sourceLines: matrix.length - 1, fileHash: crypto.createHash('sha256').update(buffer).digest('hex') };
}

const UPDATE_FIELDS = [
  'shop_name', 'order_time', 'fulfill_time',
  'buyer_name', 'buyer_account', 'province', 'item_count', 'item_kind_count',
  'order_status', 'status_code', 'remark', 'sync_date',
];

function rawObject(raw) {
  if (!raw) return {};
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('已有原始订单数据格式异常');
  return parsed;
}

function prepareOrder(order, existing) {
  const old = rawObject(existing?.raw_data);
  const oldShop = old.lingxing?.shop || existing?.shop_name;
  if (existing && (!oldShop || canonicalShop(oldShop) !== canonicalShop(order.shop_name))) {
    throw new Error('相同平台订单号的已有店铺不匹配，已跳过，避免跨店覆盖');
  }
  const oldSystem = old.lingxing?.systemOrderNo;
  if (oldSystem && oldSystem !== order.raw_data.lingxing.systemOrderNo) throw new Error('相同订单号对应的领星系统订单号不同');
  // Valid Lingxing financial values replace older values together with their currency.
  // Missing/invalid upstream values leave the corresponding stored values untouched.
  const fields = (existing ? UPDATE_FIELDS : ['platform', 'order_no', ...UPDATE_FIELDS])
    .filter(key => order[key] !== undefined && order[key] !== null && order[key] !== '');
  const monetaryFields = ['currency', 'total_amount', 'paid_amount'];
  const financialIssue = order.raw_data.lingxing.financialIssue;
  if (!financialIssue) {
    for (const field of monetaryFields) {
      if (order[field] !== undefined) fields.push(field);
    }
  }
  const raw = {
    ...order.raw_data,
    order: { ...(old.order || {}), ...Object.fromEntries(Object.entries(order.raw_data.order).filter(([, value]) => value !== null && value !== undefined && value !== '')) },
    previous_source: old.previous_source || (old.source !== 'lingxing-excel' ? old.source : undefined),
  };
  // Keep a bounded copy of the original item data when switching data sources.
  if (old.source && old.source !== 'lingxing-excel') raw.previous_items = old.items;
  else if (old.previous_items) raw.previous_items = old.previous_items;
  return { fields, raw: stableJson(raw), financialIssue };
}

async function saveLingxingOrders(db, orders, { connection: suppliedConnection } = {}) {
  const result = { inserted: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, financialFilled: 0, issues: [] };
  if (!orders.length) return result;
  const connection = suppliedConnection || await db.getConnection();
  let locked = false;
  try {
    if (!suppliedConnection) {
      const [[lock]] = await connection.query("SELECT GET_LOCK('huiyi_lingxing_excel', 5) AS acquired");
      if (Number(lock.acquired) !== 1) throw new Error('已有领星导入正在运行，请稍后重试');
      locked = true;
      await connection.beginTransaction();
    }
    for (const order of orders) {
      const [[existing]] = await connection.query('SELECT * FROM orders WHERE platform = ? AND order_no = ? FOR UPDATE', [order.platform, order.order_no]);
      let prepared;
      try { prepared = prepareOrder(order, existing); }
      catch (error) {
        result.skipped++;
        result.issues.push({ orderNo: order.order_no, reason: error.message });
        continue;
      }
      const { fields, raw } = prepared;
      if (prepared.financialIssue) result.issues.push({ orderNo: order.order_no, reason: prepared.financialIssue });
      const values = fields.map(key => order[key]);
      if (existing) {
        const oldRaw = rawObject(existing.raw_data);
        const sameFields = fields.every(key => {
          const value = existing[key];
          if (value instanceof Date) {
            const date = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
            const time = `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}:${String(value.getSeconds()).padStart(2, '0')}`;
            return (key === 'sync_date' ? date : `${date} ${time}`) === order[key];
          }
          if (['total_amount', 'paid_amount'].includes(key) && value !== null && value !== undefined) return Number(value) === Number(order[key]);
          return String(value ?? '') === String(order[key] ?? '');
        });
        if (sameFields && stableJson(oldRaw) === raw) { result.unchanged++; continue; }
        if (fields.some(key => ['total_amount', 'paid_amount', 'currency'].includes(key) && String(existing[key] ?? '') !== String(order[key] ?? ''))) result.financialFilled++;
        await connection.query(`UPDATE orders SET ${fields.map(key => `\`${key}\` = ?`).join(', ')}, raw_data = ? WHERE id = ?`, [...values, raw, existing.id]);
        result.updated++;
      } else {
        if (fields.includes('total_amount') || fields.includes('paid_amount')) result.financialFilled++;
        const columns = [...fields, 'raw_data', 'is_counted'];
        await connection.query(`INSERT INTO orders (${columns.map(key => `\`${key}\``).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, [...values, raw, 0]);
        result.inserted++;
      }
    }
    if (!suppliedConnection) await connection.commit();
    return result;
  } catch (error) {
    if (!suppliedConnection) await connection.rollback();
    // Do not include raw SQL/customer values in an import error response.
    throw new Error(error.code ? `领星订单写入失败（${error.code}），本次领星写入已回滚` : error.message);
  } finally {
    if (!suppliedConnection) {
      if (locked) await connection.query("SELECT RELEASE_LOCK('huiyi_lingxing_excel')").catch(() => {});
      connection.release();
    }
  }
}

module.exports = { isLingxingHeader, parseLingxingWorkbook, saveLingxingOrders, prepareOrder, statusCode, dateTime };
