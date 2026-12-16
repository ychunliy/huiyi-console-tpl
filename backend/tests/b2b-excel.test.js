const { test } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { parseB2bWorkbook, COLUMNS, decimalSum } = require('../services/b2b-excel.service');

function workbook(rows, title = true) {
  const wb = XLSX.utils.book_new();
  const header = COLUMNS.map(c => c.label);
  const data = rows.map(row => header.map(label => Object.hasOwn(row, label) ? row[label] : ''));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...(title ? [['销售订单']] : []), header, ...data]), '销售订单');
  return XLSX.write(wb, { type:'buffer', bookType:'xlsx' });
}
const base = { 单据编号行:'SO-1', 单据行号:40, 业务日期:46373, 创建时间:'2025.03.01 16:22:34', 销售数量:2,
  '价税合计(核算币种)':0, '未税总金额(交易币种)':100, 单品毛利润:0.005, 采购总金额:1.125, 订单总利润:0,
  供应商:'', 销售业务员:'甲', 备注:'  多行备注\n'+'长'.repeat(1100), 客户邮箱:'-' };

test('保留行内全部原值、空白、长文本及来源顺序；订单级金额不重复累计', () => {
  const second = {...base, 单据编号:'SO-1',单据行号:10,供应商:'本厂',销售业务员:'乙',订单总利润:3.155};
  const orders = parseB2bWorkbook(workbook([base,second]), 'sample.xlsx');
  assert.equal(orders.length,1);
  const order=orders[0];
  assert.equal(order.items.length,2);
  assert.deepEqual(order.items.map(i=>i.line_no),['40','10']);
  assert.equal(order.untaxed_amount,100);
  assert.equal(order.gross_profit,'0.01');
  assert.equal(order.purchase_amount,'2.25');
  assert.equal(order.order_profit,'3.155');
  assert.equal(order.total_amount,'0');
  assert.equal(order.currency,null);
  assert.equal(order.biz_date,'2026-12-17');
  assert.equal(order.created_time,'2025-03-01 16:22:34');
  const source=JSON.parse(order.items[0].raw_data);
  assert.equal(source.headers.length,42);
  assert.equal(source.values[source.headers.indexOf('供应商')],'');
  assert.equal(source.values[source.headers.indexOf('备注')],base.备注);
  assert.equal(source.values[source.headers.indexOf('客户邮箱')],'-');
  assert.equal(source.values[source.headers.indexOf('业务日期')],46373);
  assert.equal(source.displayValues[source.headers.indexOf('业务日期')],'2026-12-17 00:00:00');
  assert.equal(orders.source.sheets[0].rows,2);
});

test('重复行号、缺少单号、无效金额都报错，不静默丢行', () => {
  assert.throws(()=>parseB2bWorkbook(workbook([base,base])),/重复/);
  assert.throws(()=>parseB2bWorkbook(workbook([{...base,单据编号行:'',物料编号:'MAT'}])),/缺少单据编号/);
  assert.throws(()=>parseB2bWorkbook(workbook([{...base,销售数量:'abc'}])),/不是数字/);
});

test('支持第一行表头，保留表尾原始合计而不导入为订单', () => {
  const orders=parseB2bWorkbook(workbook([base,{'价税合计(核算币种)':1.005,销售数量:2}],false));
  assert.equal(orders.length,1);
  assert.equal(orders[0].items[0].source_row,2);
  assert.equal(orders.source.sheets[0].totals.length,1);
  assert.equal(orders.source.sheets[0].totals[0].values[COLUMNS.findIndex(c=>c.key==='tax_amount')],1.005);
});

test('精确保留千分位、负数和浮点尾数，不逐单四舍五入', () => {
  assert.equal(decimalSum([0.005,0.005,-0.001]),'0.009');
  assert.equal(decimalSum([0.1,0.2]),'0.3');
  assert.equal(decimalSum([1839.2500000000002,0]),'1839.2500000000002');
});
