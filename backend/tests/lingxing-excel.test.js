const { test } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const {
  parseLingxingWorkbook, prepareOrder, statusCode, dateTime, saveLingxingOrders,
} = require('../services/lingxing-excel.service');

const sample = {
  平台订单号: 'GR_TEST', 系统订单号: '103770593878782755', 店铺: 'Grxplore', 平台: 'Shopify',
  下单时间: '2026-11-27 22:14:41-05:00', 数量: 1, 订单状态: 'paid/unfulfilled',
  商品标题: 'Product A', MSKU: 'A', 订单金额: 32, 商品金额: 39.99,
};

function parse(rows, format) {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.json_to_sheet(rows);
  if (format) {
    const column = Object.keys(rows[0]).indexOf('订单金额');
    rows.forEach((_, index) => { sheet[XLSX.utils.encode_cell({ r: index + 1, c: column })].z = Array.isArray(format) ? format[index] : format; });
  }
  XLSX.utils.book_append_sheet(workbook, sheet, 'sheet1');
  return parseLingxingWorkbook(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'test.xlsx');
}

test('多行商品归并一个订单，数量合计，财务值不猜测', () => {
  const result = parse([sample, { ...sample, 商品标题: 'Product B', MSKU: 'B', 数量: 2, 订单金额: 8 }]);
  assert.equal(result.orders.length, 1);
  const order = result.orders[0];
  assert.equal(order.item_count, 3);
  assert.equal(order.item_kind_count, 2);
  assert.equal(order.raw_data.items.length, 2);
  assert.equal(order.order_time, '2026-11-27 22:14:41');
  for (const field of ['currency', 'paid_amount', 'total_amount', 'discount_amount', 'refund_amount', 'is_counted']) assert.equal(Object.hasOwn(order, field), false);
  assert.equal(Object.hasOwn(order.raw_data.order, '订单金额'), false);
});

test('领星按明细金额合计填两列，不重复乘数量，支持美元欧元英镑与零', () => {
  const formats = [['"$"0.00', 'USD'], ['"€"0.00', 'EUR'], ['"￡"0.00', 'GBP']];
  for (const [format, currency] of formats) {
    const order = parse([{ ...sample, 订单金额: 1.02 }, { ...sample, 数量: 2, 订单金额: 32 }], format).orders[0];
    assert.equal(order.currency, currency);
    assert.equal(order.total_amount, '33.02');
    assert.equal(order.paid_amount, '33.02');
  }
  assert.equal(parse([{ ...sample, 订单金额: 0 }], '"$"0.00').orders[0].paid_amount, '0.00');
  assert.equal(parse([{ ...sample, 订单金额: 10 }, { ...sample, 订单金额: -2 }], '"$"0.00').orders[0].paid_amount, '8.00');
  assert.equal(parse([{ ...sample, 订单金额: -2 }], '"$"0.00').orders[0].paid_amount, undefined);
});

test('文件有效金额和币种更新已有值，含0，保持金额与币种一起替换', () => {
  const order = parse([sample], '"$"0.00').orders[0];
  const existing = { shop_name: 'Grxplore', total_amount: null, paid_amount: '0.00', currency: 'USD' };
  const prepared = prepareOrder(order, existing);
  assert.ok(prepared.fields.includes('total_amount'));
  assert.ok(prepared.fields.includes('paid_amount'));
  assert.ok(prepared.fields.includes('currency'));
  const conflict = prepareOrder(order, { ...existing, currency: 'EUR' });
  assert.ok(conflict.fields.includes('total_amount'));
  assert.ok(conflict.fields.includes('paid_amount'));
  assert.ok(conflict.fields.includes('currency'));
  assert.equal(conflict.financialIssue, undefined);
  const zero = parse([{ ...sample, 订单金额: 0 }], '"$"0.00').orders[0];
  assert.ok(prepareOrder(zero, { ...existing, paid_amount: '45.00' }).fields.includes('paid_amount'));
});

test('未知币种、混合币种和缺失金额不写财务值', () => {
  const orders = [
    parse([sample], '0.00').orders[0],
    parse([sample, sample], ['"$"0.00', '"€"0.00']).orders[0],
    parse([{ ...sample, 订单金额: '' }], '"$"0.00').orders[0],
    parse([sample], '"CAD $"0.00').orders[0],
  ];
  for (const order of orders) {
    assert.equal(order.total_amount, undefined);
    assert.ok(order.raw_data.lingxing.financialIssue);
  }
});

test('跨店同号保持两单，重复商品行不会凭商品编码被误删', () => {
  const result = parse([sample, sample, { ...sample, 店铺: 'AnotherShop' }]);
  assert.equal(result.orders.length, 2);
  assert.equal(result.orders[0].item_count, 2);
});

test('缺失订单号拒绝整份，避免部分明细丢失造成错误汇总', () => {
  assert.throws(() => parse([sample, { ...sample, 平台订单号: '' }]), /整份文件拒绝/);
  assert.throws(() => parse([{ ...sample, 平台订单号: 123456789012345678 }]), /丢失精度/);
});

test('同单状态冲突、负数量和不精确系统编号报告异常，不写该单', () => {
  assert.equal(parse([sample, { ...sample, 订单状态: 'paid/fulfilled' }]).errors.length, 1);
  assert.equal(parse([{ ...sample, 数量: -1 }]).orders.length, 0);
  assert.equal(parse([{ ...sample, 系统订单号: 103770593878782755 }]).orders.length, 0);
});

test('非 Shopify 明细明确跳过，不误当1688或天猫', () => {
  const result = parse([{ ...sample, 平台: 'TikTok' }]);
  assert.equal(result.orders.length, 0);
  assert.equal(result.skipped.length, 1);
});

test('退款、部分发货、已发货及未发货状态边界', () => {
  assert.equal(statusCode('refunded/fulfilled'), 'cancelled');
  assert.equal(statusCode('partially_refunded/fulfilled'), 'shipped');
  assert.equal(statusCode('paid/unfulfilled'), 'paid');
  assert.equal(statusCode('paid/partial'), 'other');
  assert.equal(statusCode('pending/unfulfilled'), 'pending');
  assert.equal(dateTime('2026-10-01 23:00:00-04:00'), '2026-10-01 23:00:00');
  assert.equal(dateTime('2026-10-01T23:00:00Z'), '2026-10-01 23:00:00');
  assert.equal(dateTime('2026-10-01 23:00:00'), '2026-10-01 23:00:00');
  assert.equal(dateTime('2026-10-01'), '2026-10-01 00:00:00');
  assert.equal(dateTime('invalid'), null);
});

test('店铺别名匹配后，用本次文件更新下单时间；未提供财务值不覆盖', () => {
  const order = parse([sample]).orders[0];
  const existing = { shop_name: 'GR Shopify 独立站', raw_data: { source: 'shopify', order: { 币种: 'EUR' }, items: [{ SKU: 'old' }] } };
  const prepared = prepareOrder(order, existing);
  for (const field of ['currency', 'paid_amount', 'total_amount', 'refund_amount', 'is_counted']) assert.equal(prepared.fields.includes(field), false);
  assert.ok(prepared.fields.includes('order_time'));
  assert.ok(prepared.fields.includes('shop_name'));
  assert.equal(JSON.parse(prepared.raw).order.币种, 'EUR');
  assert.deepEqual(JSON.parse(prepared.raw).previous_items, [{ SKU: 'old' }]);
  assert.throws(() => prepareOrder(order, { shop_name: 'OtherShop' }), /店铺不匹配/);
});

test('有效客户、数量、状态和发货时间更新；缺失值不清空旧数据', () => {
  const order = parse([{ ...sample, 数量: 0, 收件人: 'Latest customer', '省/州': '', 发货时间: '2026-11-28 05:00:00+00:00' }]).orders[0];
  const existing = { shop_name: 'Grxplore', fulfill_time: '2026-10-01 01:00:00', province: 'Old province' };
  const prepared = prepareOrder(order, existing);
  for (const field of ['buyer_name', 'item_count', 'order_status', 'status_code', 'order_time', 'fulfill_time']) assert.ok(prepared.fields.includes(field), field);
  assert.equal(order.item_count, 0);
  assert.equal(order.fulfill_time, '2026-11-28 05:00:00');
  assert.ok(!prepared.fields.includes('province'));
  assert.ok(!prepared.fields.includes('remark'));
  const missing = prepareOrder(parse([sample]).orders[0], existing);
  assert.ok(!missing.fields.includes('fulfill_time'));
});

test('重新导入更新旧金额和币种，再次导入无变化；缺失金额仍保留已有值', async () => {
  const order = parse([sample], '"$"0.00').orders[0];
  const state = { existing: null };
  const connection = { query: async (sql, values) => {
    if (sql.startsWith('SELECT *')) return [[state.existing]];
    if (sql.startsWith('INSERT')) {
      const names = [...sql.matchAll(/`([^`]+)`/g)].map(match => match[1]);
      state.existing = { id: 1, ...Object.fromEntries(names.map((name, i) => [name, values[i]])) };
      return [{}];
    }
    if (sql.startsWith('UPDATE')) {
      const names = [...sql.matchAll(/`([^`]+)`/g)].map(match => match[1]);
      names.forEach((name, index) => { state.existing[name] = values[index]; });
      state.existing.raw_data = values[values.length - 2];
      return [{}];
    }
    throw new Error('Unexpected write: ' + sql);
  } };
  const first = await saveLingxingOrders(null, [order], { connection });
  assert.equal(first.inserted, 1);
  state.existing.paid_amount = '45.00';
  state.existing.currency = 'EUR';
  const second = await saveLingxingOrders(null, [order], { connection });
  assert.equal(second.updated, 1);
  assert.equal(second.inserted, 0);
  assert.equal(state.existing.paid_amount, '32.00');
  assert.equal(state.existing.currency, 'USD');
  const third = await saveLingxingOrders(null, [order], { connection });
  assert.equal(third.unchanged, 1);
  assert.equal(state.existing.is_counted, 0);
  const absent = parse([sample]).orders[0];
  await saveLingxingOrders(null, [absent], { connection });
  assert.equal(state.existing.paid_amount, '32.00');
  assert.equal(state.existing.currency, 'USD');
});
