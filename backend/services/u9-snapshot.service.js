const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

function dateWindow(now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const start = new Date(today + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - 89);
  const endExclusive = new Date(today + 'T00:00:00Z');
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  return { start: start.toISOString().slice(0, 10), end: today,
    endExclusive: endExclusive.toISOString().slice(0, 10) };
}

function filtersFor(organization, window) {
  // Verified against this U9 environment: le means >=, gt means <.
  // Operators in this endpoint are reversed relative to conventional names.
  return [
    { Field: 'Org.Code', Operator: 'eq', Value: organization, Logic: 'and' },
    { Field: 'Status', Operator: 'eq', Value: '3', Logic: 'and' },
    { Field: 'BusinessDate', Operator: 'le', Value: window.start + ' 00:00:00', Logic: 'and' },
    { Field: 'BusinessDate', Operator: 'gt', Value: window.endExclusive + ' 00:00:00', Logic: 'and' },
  ];
}

const inventoryFields = ['ID', 'DocNo', 'BusinessDate', 'Org.Code', 'Status.Value', 'Status.Name',
  'ModifiedOn', 'SOLines.ID', 'SOLines.DocLineNo'];
const snapshotFields = [...inventoryFields, 'DocumentType.Name', 'SaleDepartment.Name', 'Seller.Name', 'TradePath.Code',
  'OrderBy.Code', 'OrderBy.Name', 'OrderBy.Customer.CreatedOn', 'OrderBy.Customer.DescFlexField.CombineName',
  'DescFlexField.CombineName', 'Memo', 'CreatedOn', 'TotalMoneyTC', 'TotalMoneyAC', 'TotalMoneyFC',
  'PreRecMoneyAC',
  'TotalTaxTC', 'TotalTaxAC', 'TotalTaxFC', 'TC.Code', 'TC.Name', 'AC.Code', 'AC.Name',
  'SOLines.ItemInfo.ItemCode', 'SOLines.ItemInfo.ItemName', 'SOLines.ItemInfo.ItemID.SPECS',
  'SOLines.FinallyPriceTC', 'SOLines.OrderPriceTC', 'SOLines.OrderByQtyTU', 'SOLines.TotalMoneyTC', 'SOLines.TotalMoneyAC',
  'SOLines.TotalMoneyFC', 'SOLines.TaxMoneyTC', 'SOLines.TaxMoneyAC', 'SOLines.TaxMoneyFC',
  'SOLines.Memo', 'SOLines.DescFlexField.CombineName',
  'SOLines.SOLineSumInfo.SumRFMoneyAC', 'SOLines.SOLineSumInfo.SumRDMoneyAC',
  'SOLines.SOLineSumInfo.SumRecMoneyAC', 'SOLines.SOLineSumInfo.SumShipQtyTU',
  ...['', 'SOLines.', 'OrderBy.Customer.'].flatMap(root => Array.from({ length: 30 }, (_, i) =>
    root + 'DescFlexField.PrivateDescSeg' + (i + 1))),
  ...['', 'SOLines.'].flatMap(root => Array.from({ length: 10 }, (_, i) => root + 'DescFlexField.PubDescSeg' + (i + 1)))];

function inventory(rows, organization, window) {
  const orders = new Map(), lines = new Set();
  for (const row of rows) {
    assert.equal(row.Org?.Code, organization, 'U9返回了其他组织的订单');
    assert.equal(row.Status?.Value, '3', 'U9返回了非已核准订单');
    assert.equal(row.Status?.Name, '已核准', 'U9状态编码与名称不一致');
    const date = String(row.BusinessDate || '').slice(0, 10);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= window.start && date <= window.end,
      'U9返回了90天范围外的订单');
    assert.ok(row.ID && row.DocNo && row.ModifiedOn, 'U9订单主键、单号或版本缺失');
    assert.ok(!orders.has(row.ID), 'U9分页存在重复订单');
    assert.ok(Array.isArray(row.SOLines) && row.SOLines.length, 'U9订单明细缺失');
    const lineNumbers = new Set();
    for (const line of row.SOLines) {
      assert.ok(line.ID && line.DocLineNo, 'U9订单明细主键或行号缺失');
      assert.ok(!lines.has(line.ID), 'U9明细ID重复');
      assert.ok(!lineNumbers.has(String(line.DocLineNo)), 'U9订单行号重复');
      lines.add(line.ID); lineNumbers.add(String(line.DocLineNo));
    }
    orders.set(row.ID, { docNo: row.DocNo, date, version: row.ModifiedOn,
      lines: row.SOLines.map(l => [l.ID, l.DocLineNo]).sort((a, b) => a[0].localeCompare(b[0])) });
  }
  assert.ok(orders.size, 'U9返回空数据；禁止自动清空本地订单');
  return { orders: [...orders].sort((a, b) => a[0].localeCompare(b[0])), lineCount: lines.size };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function digest(rows) {
  const normalized = rows.map(row => ({ ...row, SOLines: [...row.SOLines].sort((a, b) => a.ID.localeCompare(b.ID)) }))
    .sort((a, b) => a.ID.localeCompare(b.ID));
  return createHash('sha256').update(JSON.stringify(canonical(normalized))).digest('hex');
}

async function downloadSnapshot(client, { now = new Date(), pageSize = 100, maxPages = 2000,
  onProgress = () => {} } = {}) {
  const window = dateWindow(now), filters = filtersFor(client.organization, window);
  // An unpaged narrow query provides independent order/line identity control.
  const before = inventory(await client.query({ fields: inventoryFields, filters, pageSize: -1 }), client.organization, window);
  async function paged(pass) {
    const rows = [];
    for (let page = 1; page <= maxPages; page++) {
      const batch = await client.query({ fields: snapshotFields, filters, page, pageSize });
      assert.ok(batch.length <= pageSize, 'U9未遵守分页上限');
      if (!batch.length) return rows;
      rows.push(...batch);
      onProgress({ pass, page, downloadedOrders: rows.length });
      assert.ok(rows.length <= before.orders.length, '下载期间U9订单新增或分页重复，请重试');
      // Fetch through an empty terminal page; do not assume a short page is last.
    }
    throw new Error('U9分页超过上限，禁止使用不完整数据');
  }
  const first = await paged(1);
  assert.deepEqual(inventory(first, client.organization, window), before, 'U9完整数据与源端订单/明细清单不一致');
  const second = await paged(2);
  assert.deepEqual(inventory(second, client.organization, window), before, 'U9下载期间订单发生变化');
  assert.equal(digest(first), digest(second), 'U9下载期间字段发生变化，请重试');
  const after = inventory(await client.query({ fields: inventoryFields, filters, pageSize: -1 }), client.organization, window);
  assert.deepEqual(after, before, 'U9下载前后记录数、明细或版本发生变化，请重试');
  return { window, organization: client.organization, orders: first,
    report: { sourceOrders: first.length, sourceLines: before.lineCount, sourceInventoryMatched: true,
      repeatedDownloadMatched: true, duplicateOrders: 0, duplicateLines: 0, sha256: digest(first),
      full42FieldMappingVerified: false, databaseModified: false } };
}
module.exports = { dateWindow, filtersFor, inventoryFields, snapshotFields, inventory, digest, downloadSnapshot };
