const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { createReader } = require('../services/1688-client.service');
const { window90 } = require('../services/lingxing-orders.service');
const { download, downloadForSync, replaceSnapshot } = require('../services/1688-orders.service');

const range = window90();
const first = range.start.replaceAll('-', '') + '000000000+0800';
const last = range.end.replaceAll('-', '') + '235959999+0800';
function record(no, overrides) {
  return {
    baseInfo: { idOfStr: String(no), sellerLoginId: 'mock-shop', createTime: first, status: 'success',
      totalAmount: 20.23, shippingFee: 2, discount: -177, refundPayment: 100, refund: 1, payTime: last,
      buyerContact: { phone: 'private-phone' }, ...overrides },
    productItems: [{ name: '零件', quantity: 1 }, { name: '机箱', quantity: 2 }],
    tradeTerms: [{ payStatusDesc: '已付款', phasAmount: 20.23 }],
  };
}
const response = (...result) => ({ success: true, totalRecord: result.length, result });
const batch = () => download(() => response(record(1), record(2)));

test('卖家列表请求不跟随跳转，不丢失长订单号，报错不泄露凭据', async t => {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  const config = { key: '123', secret: 'fake-secret', token: 'fake-token' };
  let sent;
  axios.defaults.adapter = async req => {
    sent = req;
    return { status: 200, data: '{"success":true,"result":[{"id":1234567890123456789}]}' };
  };
  const result = await createReader(config)({ page: 1, pageSize: 50, createStartTime: first, createEndTime: last,
    orderStatus: 'waitbuyerreceive' });
  assert.equal(sent.url, 'https://gw.open.1688.com/openapi/param2/1/com.alibaba.trade/alibaba.trade.getSellerOrderList/123');
  assert.equal(sent.maxRedirects, 0);
  assert.equal(sent.method, 'post');
  assert.equal(new URLSearchParams(sent.data).get('createStartTime'), first);
  assert.equal(new URLSearchParams(sent.data).get('orderStatus'), 'waitbuyerreceive');
  assert.equal(result.result[0].id, '1234567890123456789');
  axios.defaults.adapter = async () => ({ status: 403, data: '{"error_message":"token fake-token"}' });
  await assert.rejects(createReader(config)({}), e => /令牌/.test(e.message) && !e.message.includes(config.token));
});

test('定时同步只请求并接受等待买家确认收货的订单', async () => {
  const batch = await downloadForSync(({ orderStatus }) => {
    assert.equal(orderStatus, 'waitbuyerreceive');
    return response(record(1, { status: 'waitbuyerreceive' }));
  });
  assert.equal(batch.total, 1);
  assert.equal(batch.statusFiltered, true);
  assert.equal(batch.rows[0].order_status, '等待买家确认收货');
  await assert.rejects(downloadForSync(() => response(record(1, { status: 'send_goods_but_not_fund' }))), /不属于请求的状态/);
  await assert.rejects(downloadForSync(() => response()), /订单为空/);
});

test('含今天的北京时间90天，含首尾毫秒，按订单而非商品行计价', async () => {
  const calls = [];
  const { rows } = await download(args => {
    calls.push(args);
    const result = args.page === 1 ? Array.from({length: 50}, (_,i) => record(i+1)) : [record(51, { createTime: last })];
    return { ...response(...result), totalRecord: 51 };
  });
  assert.equal((Date.parse(range.until) - Date.parse(range.start)) / 86400000, 90);
  assert.deepEqual(calls, [1,2].map(page => ({ page, pageSize: 50, createStartTime: first, createEndTime: last })));
  assert.equal(rows[0].order_time, range.start + ' 00:00:00');
  assert.equal(rows.at(-1).order_time, range.end + ' 23:59:59');
  assert.equal(rows[0].item_count, 3);
  assert.equal(rows[0].paid_amount, '20.23');
  assert.equal(rows[0].discount_amount, '-1.77');
  assert.equal(rows[0].refund_amount, '1.00');
  assert.equal(rows[0].is_counted, 1);
  assert.doesNotMatch(rows[0].raw_data, /private-phone|mock-shop/);
});

test('未付款和已取消订单不计入业绩，不把退款当作新增付款', async () => {
  const unpaid = record(1, { status: 'waitbuyerpay', payTime: null, refund: 0, refundPayment: 0 });
  unpaid.tradeTerms = [{ payStatusDesc: '未付款', phasAmount: 20.23 }];
  const closed = record(2, { status: 'cancel', refund: 20.23, refundPayment: 2023 });
  closed.tradeTerms[0].payStatusDesc = '全额退款';
  const {rows} = await download(() => response(unpaid, closed));
  assert.deepEqual(rows.map(r => [r.status_code,r.is_counted,r.paid_amount,r.refund_amount]),
    [['pending',0,'0.00','0.00'],['cancelled',0,'20.23','20.23']]);
});

test('空结果、缺页、重复、跨店、异常日期和金额均停止', async () => {
  await assert.rejects(download(() => response()), /为空/);
  await assert.rejects(download(() => ({ ...response(record(1)), totalRecord: 2 })), /分页/);
  await assert.rejects(download(() => response(record(1), record(1))), /重复/);
  await assert.rejects(download(() => response(record(1), record(2, { sellerLoginId: 'another' }))), /多个卖家/);
  await assert.rejects(download(() => response(record(1, {createTime: range.until.replaceAll('-', '')+'000000000+0800'}))), /超出/);
  await assert.rejects(download(() => response(record(1, {refundPayment: 1}))), /退款金额/);
  await assert.rejects(download(() => response(record(1, {totalAmount: null}))), /金额异常/);
});

test('临时表验证手工单去重、跨店保护、过期清理、重跑、缺单保护和回滚', {skip: process.env.ALI1688_TEMP_TEST !== '1'}, async () => {
  require('../config/load-env');
  const env = process.env;
  assert.equal(env.DB_HOST, '127.0.0.1');
  assert.ok(['huiyi_test','console_backend_test'].includes(env.DB_NAME));
  const db = await require('mysql2/promise').createConnection({ host: env.DB_HOST, port: env.DB_PORT, user: env.DB_USER,
    password: env.DB_PASSWORD, database: env.DB_NAME, dateStrings: true });
  try {
    await db.query('CREATE TEMPORARY TABLE ali1688_temp_orders LIKE orders');
    let fail = false;
    const isolated = { query(sql, args) {
      if (fail && sql.startsWith('INSERT')) throw new Error('模拟失败');
      return db.query(sql.replace(/(FROM|INTO) orders\b/g, '$1 ali1688_temp_orders'), args);
    }, beginTransaction: () => db.beginTransaction(), commit: () => db.commit(), rollback: () => db.rollback() };
    const data = await batch();
    await assert.rejects(replaceSnapshot(isolated, data, true), /无法匹配/);
    await db.query(`INSERT INTO ali1688_temp_orders (platform,shop_name,order_no,order_time,raw_data) VALUES
      ('alibaba1688','硕为科技 1688','1',?,JSON_OBJECT('source','alibaba1688')),
      ('alibaba1688','硕为科技 1688','csv','2010-01-01',JSON_OBJECT('source','alibaba1688')),
      ('alibaba1688','另一店','other','2010-01-01',JSON_OBJECT('source','1688-api','sellerKey','other')),
      ('amazon','AMZ','1','2010-01-01',JSON_OBJECT('source','lingxing-api'))`, [range.start]);
    const saved = async () => (await db.query('SELECT id,order_no,platform,raw_data FROM ali1688_temp_orders ORDER BY id'))[0];
    const before = await saved();
    assert.equal((await replaceSnapshot(isolated, data)).manual, 1);
    assert.deepEqual(await saved(), before);
    assert.equal((await replaceSnapshot(isolated, data, true)).added, 1);
    const imported = await saved();
    assert.deepEqual(imported.slice(0, 4), before);
    assert.equal(imported.length, 5);
    await db.query(`INSERT INTO ali1688_temp_orders (platform,shop_name,order_no,order_time,raw_data)
      VALUES ('alibaba1688','硕为科技 1688','old','2010-01-01',JSON_OBJECT('source','1688-api','sellerKey',?))`, [data.seller]);
    assert.equal((await replaceSnapshot(isolated, data, true)).expired, 1);
    assert.deepEqual(await saved(), imported);
    const missing = await download(() => response(record(1)));
    await assert.rejects(replaceSnapshot(isolated, missing, true), /未返回/);
    const changed = await download(() => response(record(2, { sellerLoginId: 'another' })));
    await assert.rejects(replaceSnapshot(isolated, changed, true), /授权店铺/);
    fail = true;
    await assert.rejects(replaceSnapshot(isolated, data, true), /模拟失败/);
    assert.deepEqual(await saved(), imported);
    fail = false;
    const pendingReceipt = await downloadForSync(() => response(record(3, { status: 'waitbuyerreceive' })));
    assert.equal((await replaceSnapshot(isolated, pendingReceipt, true)).excluded, 1);
    assert.deepEqual((await saved()).slice(0, 4), before);
    assert.equal((await saved()).at(-1).order_no, '3');
  } finally { await db.end(); }
});
