// Keep the source rows alongside searchable order fields. Never reconstruct an
// Excel row from the order header: suppliers and sales people can differ by line.
const XLSX = require('xlsx');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const COLUMNS = [
  ['doc_type', '单据类型行'], ['supplier', '供应商'], ['status', '状态'],
  ['department', '部门'], ['sales_person', '销售业务员'], ['clerk', '业务员'],
  ['document_no', '单据编号'], ['order_no', '单据编号行'], ['purchase_order_no', '采购订单号'],
  ['biz_date', '业务日期'], ['line_no', '单据行号'], ['customer_type', '新老客户'],
  ['created_time', '创建时间'], ['customer', '客户'], ['material_no', '物料编号'],
  ['material_name', '物料名称'], ['spec', '规格型号'], ['unit_price', '销售单价'],
  ['quantity', '销售数量'], ['pre_amount', '预收金额(核算币种)'], ['local_amount', '金额（本位币）'],
  ['untaxed_total', '未税总金额(交易币种)'], ['untaxed_line_amount', '销售订单行.未税金额(交易币种)'],
  ['sales_fx_amount', '销售总额(核算币种)'], ['sales_local_amount', '销售总额(本币)'],
  ['tax_amount', '价税合计(核算币种)'], ['delivery_method', '交货方式'], ['remark', '备注'],
  ['address', '收货地址信息'], ['country', '客户国家'], ['province', '客户省份/地区'],
  ['city', '客户城市'], ['customer_source', '客户来源'], ['ship_status', '发货情况'],
  ['customer_email', '客户邮箱'], ['purchase_price', '采购单价'], ['purchase_total', '采购总金额'],
  ['purchase_order_total', '采购单总额'], ['return_amount', '退货金额'],
  ['gross_profit', '单品毛利润'], ['gross_profit_rate', '单品毛利润率'], ['order_profit', '订单总利润'],
].map(([key, label]) => ({ key, label, numeric: [
  'unit_price', 'quantity', 'pre_amount', 'local_amount', 'untaxed_total', 'untaxed_line_amount',
  'sales_fx_amount', 'sales_local_amount', 'tax_amount', 'purchase_price', 'purchase_total',
  'purchase_order_total', 'return_amount', 'gross_profit', 'gross_profit_rate', 'order_profit',
].includes(key) }));

const ORDER_FIELDS = [
  'order_no', 'biz_date', 'doc_type', 'supplier', 'status', 'department', 'sales_person',
  'clerk', 'purchase_order_no', 'customer_type', 'created_time', 'customer', 'delivery_method',
  'address', 'country', 'province', 'city', 'customer_source', 'ship_status', 'customer_email',
  'line_count', 'item_count', 'total_amount', 'untaxed_amount', 'purchase_amount',
  'refund_amount', 'gross_profit', 'currency', 'remark', 'order_profit', 'source_file', 'source_hash',
];
const ITEM_FIELDS = [
  'order_no', 'line_no', 'material_no', 'material_name', 'spec', 'unit_price', 'quantity',
  'pre_amount', 'local_amount', 'untaxed_total', 'untaxed_line_amount', 'sales_fx_amount',
  'sales_local_amount', 'tax_amount', 'purchase_price', 'purchase_total', 'purchase_order_total',
  'return_amount', 'gross_profit', 'gross_profit_rate', 'remark', 'order_profit', 'source_row', 'raw_data',
];
const numericFields = COLUMNS.filter(c => c.numeric).map(c => c.key);
const ORDER_ADDITIONS = { order_profit: 'DECIMAL(32,14) NULL', source_file: 'VARCHAR(255) NULL', source_hash: 'VARCHAR(64) NULL' };
const ITEM_ADDITIONS = { order_profit: 'DECIMAL(32,14) NULL', source_row: 'INT NULL', raw_data: 'LONGTEXT NULL' };
const ORDER_DECIMALS = ['item_count', 'total_amount', 'untaxed_amount', 'purchase_amount', 'refund_amount', 'gross_profit', 'order_profit'];
const IMPORT_FILES_SQL = `CREATE TABLE IF NOT EXISTS b2b_import_files (
  file_hash VARCHAR(64) PRIMARY KEY, file_name VARCHAR(255) NOT NULL,
  source_data LONGTEXT NOT NULL, imported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
const text = value => value === undefined || value === null || String(value).trim() === '' ? null : String(value);

// Decimal addition avoids rounding every order to cents and losing .005 values.
function decimalSum(values) {
  const scale = 14, factor = 10n ** BigInt(scale);
  let sum = 0n;
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`无效数字：${value}`);
    const s = /e/i.test(String(value)) ? n.toFixed(scale) : String(value);
    const negative = s.startsWith('-'), [whole, fraction = ''] = s.replace(/^[+-]/, '').split('.');
    const scaled = BigInt(whole || '0') * factor + BigInt((fraction + '0'.repeat(scale)).slice(0, scale));
    sum += negative ? -scaled : scaled;
  }
  const negative = sum < 0n;
  if (negative) sum = -sum;
  const fraction = (sum % factor).toString().padStart(scale, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${sum / factor}${fraction ? '.' + fraction : ''}`;
}

function excelDate(value, time = false) {
  if (typeof value === 'number') return XLSX.SSF.format(time ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd', value);
  const match = String(value || '').match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2}):(\d{1,2}))?/);
  if (!match) return null;
  const p = v => String(v || '0').padStart(2, '0');
  return `${match[1]}-${p(match[2])}-${p(match[3])}${time ? ` ${p(match[4])}:${p(match[5])}:${p(match[6])}` : ''}`;
}

function parseB2bWorkbook(input, fileName = '') {
  const workbook = typeof input === 'string' ? XLSX.readFile(input) : XLSX.read(input, { type: 'buffer' });
  const groups = new Map();
  let found = false;
  const metadata = { fileName: fileName || (typeof input === 'string' ? path.basename(input) : ''), sheets: [] };
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true });
    const headerIndex = matrix.findIndex(row => row.includes('单据编号行') || row.includes('单据编号'));
    if (headerIndex < 0) continue;
    found = true;
    const headers = matrix[headerIndex].map((name, i) => name === null ? null : { label: String(name).trim(), index: i }).filter(Boolean);
    if (!headers.some(h => h.label === '单据行号')) throw new Error(`${sheetName} 缺少「单据行号」`);
    const sheetInfo = { name: sheetName, headers: headers.map(h => h.label), totals: [], rows: 0 };
    metadata.sheets.push(sheetInfo);
    for (let index = headerIndex + 1; index < matrix.length; index++) {
      const values = headers.map(h => matrix[index][h.index] ?? null);
      const source = Object.fromEntries(headers.map((h, i) => [h.label, values[i]]));
      const orderNo = text(source['单据编号行']) || text(source['单据编号']);
      if (!orderNo) {
        if (values.some(v => v !== null && v !== '')) {
          // Only a numeric footer is a total. Never silently discard an orphan item.
          if (text(source['物料编号']) || text(source['物料名称']) || text(source['单据行号']))
            throw new Error(`${sheetName} 第 ${index + 1} 行缺少单据编号`);
          sheetInfo.totals.push({ row: index + 1, values });
        }
        continue;
      }
      const lineNo = text(source['单据行号']);
      if (!lineNo) throw new Error(`${sheetName} 第 ${index + 1} 行缺少单据行号`);
      const fields = {};
      for (const column of COLUMNS) {
        const value = source[column.label];
        if (column.numeric) {
          const n = value === null || value === undefined || value === '' ? null : Number(String(value).replace(/,/g, ''));
          if (n !== null && !Number.isFinite(n)) throw new Error(`${sheetName} 第 ${index + 1} 行「${column.label}」不是数字`);
          fields[column.key] = n;
        } else fields[column.key] = text(value);
      }
      fields.biz_date = excelDate(source['业务日期']);
      fields.created_time = excelDate(source['创建时间'], true);
      if (!fields.biz_date) throw new Error(`${sheetName} 第 ${index + 1} 行业务日期无效`);
      const displayValues = headers.map((h, i) => h.label === '业务日期' && typeof values[i] === 'number'
        ? excelDate(values[i], true) : values[i]);
      const raw = { headers: headers.map(h => h.label), values, displayValues, sheet: sheetName, row: index + 1, file: metadata.fileName };
      const item = { ...fields, order_no: orderNo, line_no: lineNo, source_row: index + 1, raw_data: JSON.stringify(raw) };
      if (!groups.has(orderNo)) groups.set(orderNo, []);
      const items = groups.get(orderNo);
      if (items.some(it => it.line_no === lineNo)) throw new Error(`${sheetName} 第 ${index + 1} 行重复：${orderNo} / ${lineNo}`);
      items.push(item);
      sheetInfo.rows++;
    }
  }
  if (!found) throw new Error('未找到包含「单据编号行」的销售订单表头');
  if (!groups.size) throw new Error('文件没有可导入的订单明细');
  const orders = [];
  for (const [orderNo, items] of groups) {
    const first = items[0];
    const order = Object.fromEntries(ORDER_FIELDS.map(key => [key, items.find(it => it[key] !== null && it[key] !== undefined)?.[key] ?? null]));
    Object.assign(order, {
      order_no: orderNo, biz_date: first.biz_date, created_time: first.created_time,
      line_count: items.length, item_count: decimalSum(items.map(it => it.quantity)),
      total_amount: decimalSum(items.map(it => it.tax_amount)),
      // The order-level untaxed total repeats on every line in the source.
      untaxed_amount: first.untaxed_total,
      purchase_amount: decimalSum(items.map(it => it.purchase_total)),
      refund_amount: decimalSum(items.map(it => it.return_amount)),
      gross_profit: decimalSum(items.map(it => it.gross_profit)),
      order_profit: decimalSum(items.map(it => it.order_profit)),
      currency: null, source_file: metadata.fileName,
      source_hash: createHash('sha256').update(JSON.stringify(items)).digest('hex'), items,
    });
    orders.push(order);
  }
  Object.defineProperty(orders, 'source', { value: metadata });
  return orders;
}

let schemaReady;
async function ensureB2bSchema(db) {
  if (!schemaReady) schemaReady = (async () => {
    const sql = fs.readFileSync(path.join(__dirname, '../db/migrations/2026-11-10_create_b2b_orders.sql'), 'utf8');
    for (const statement of sql.split(';').map(s => s.trim()).filter(Boolean)) await db.query(statement);
    const [orderColumns] = await db.query('SHOW COLUMNS FROM b2b_orders');
    const [itemColumns] = await db.query('SHOW COLUMNS FROM b2b_order_items');
    const changes = (columns, additions, decimals) => {
      const result = [];
      for (const [name, type] of Object.entries(additions)) if (!columns.some(c => c.Field === name)) result.push(`ADD COLUMN \`${name}\` ${type}`);
      for (const column of columns) {
        if (decimals.includes(column.Field) && column.Type.toLowerCase() !== 'decimal(32,14)') result.push(`MODIFY COLUMN \`${column.Field}\` DECIMAL(32,14) NULL`);
        if (column.Field === 'remark' && column.Type.toLowerCase() !== 'longtext') result.push('MODIFY COLUMN remark LONGTEXT NULL');
      }
      return result;
    };
    const orderChanges = changes(orderColumns, ORDER_ADDITIONS, ORDER_DECIMALS);
    const itemChanges = changes(itemColumns, ITEM_ADDITIONS, numericFields);
    if (orderChanges.length) await db.query(`ALTER TABLE b2b_orders ${orderChanges.join(', ')}`);
    if (itemChanges.length) await db.query(`ALTER TABLE b2b_order_items ${itemChanges.join(', ')}`);
    await db.query(IMPORT_FILES_SQL);
  })().catch(error => { schemaReady = null; throw error; });
  await schemaReady;
}

async function saveB2bOrders(db, orders, sources = []) {
  if (!orders.length) return 0;
  await ensureB2bSchema(db);
  const conn = await db.getConnection();
  let total = 0;
  try {
    await conn.beginTransaction();
    for (const order of orders) {
      const [[existing]] = await conn.query('SELECT id, source_hash FROM b2b_orders WHERE order_no = ? FOR UPDATE', [order.order_no]);
      if (existing?.source_hash === order.source_hash) { total += order.items.length; continue; }
      await conn.query(`INSERT INTO b2b_orders (${ORDER_FIELDS.map(f => `\`${f}\``).join(',')}) VALUES (?) ON DUPLICATE KEY UPDATE ${ORDER_FIELDS.filter(f => f !== 'order_no').map(f => `\`${f}\`=VALUES(\`${f}\`)`).join(',')}`, [ORDER_FIELDS.map(f => order[f] ?? null)]);
      const [[row]] = await conn.query('SELECT id FROM b2b_orders WHERE order_no = ?', [order.order_no]);
      await conn.query('DELETE FROM b2b_order_items WHERE order_id = ?', [row.id]);
      const rows = order.items.map(item => [row.id, ...ITEM_FIELDS.map(f => item[f] ?? null)]);
      for (let i = 0; i < rows.length; i += 200) await conn.query(`INSERT INTO b2b_order_items (order_id,${ITEM_FIELDS.map(f => `\`${f}\``).join(',')}) VALUES ?`, [rows.slice(i, i + 200)]);
      total += rows.length;
    }
    for (const source of sources) await conn.query('INSERT INTO b2b_import_files (file_hash,file_name,source_data) VALUES (?,?,?) ON DUPLICATE KEY UPDATE file_name=VALUES(file_name),source_data=VALUES(source_data)', [source.hash, source.fileName, JSON.stringify(source.metadata)]);
    await conn.commit();
    return total;
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}

// Self-contained SQL export can upgrade either an existing or an empty database.
function buildB2bSchemaSql() {
  const lines = [fs.readFileSync(path.join(__dirname, '../db/migrations/2026-11-10_create_b2b_orders.sql'), 'utf8')];
  for (const [table, additions, decimals] of [['b2b_orders', ORDER_ADDITIONS, ORDER_DECIMALS], ['b2b_order_items', ITEM_ADDITIONS, numericFields]]) {
    for (const [name, type] of Object.entries(additions)) {
      lines.push(`SET @b2b_schema_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='${table}' AND COLUMN_NAME='${name}')=0, 'ALTER TABLE ${table} ADD COLUMN ${name} ${type}', 'SELECT 1');`,
        'PREPARE b2b_schema_stmt FROM @b2b_schema_sql;', 'EXECUTE b2b_schema_stmt;', 'DEALLOCATE PREPARE b2b_schema_stmt;');
    }
    lines.push(`ALTER TABLE ${table} ${decimals.map(name => `MODIFY COLUMN ${name} DECIMAL(32,14) NULL`).concat('MODIFY COLUMN remark LONGTEXT NULL').join(', ')};`);
  }
  lines.push(IMPORT_FILES_SQL + ';');
  return lines.join('\n');
}

module.exports = { COLUMNS, ORDER_FIELDS, ITEM_FIELDS, numericFields, decimalSum, excelDate, parseB2bWorkbook, ensureB2bSchema, saveB2bOrders, buildB2bSchemaSql };
