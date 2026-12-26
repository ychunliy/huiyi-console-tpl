const test = require('node:test');
const assert = require('node:assert/strict');
const { download, window90, replaceSnapshot } = require('../services/lingxing-orders.service');

function reading(platform, body) {
  const today = window90().end;
  if (platform === 'amazon') {
    if (body.end_date <= today) return { data: [], total: 0 };
    return { total: 2, data: [{ amazon_order_id: `A${body.offset}`, seller_name: 'AMZ', sid: 21, order_status: 'Shipped',
      purchase_date_local: `${today} 02:00:00`, order_total_amount: '2.40', order_total_currency_code: 'USD',
      item_list: [{ quantity_ordered: 2 }] }] };
  }
  if (body.endDate < today) return { data: { list: [], total: 0 } };
  return { data: { total: 1, current: 1, list: [{ order: { platformCode: '10002', platformOrderName: 'GR1',
    platformOrderNo: '999', storeName: 'Grxplore', purchaseTime: `${today} 00:00:00 -4:00`, paymentStatusName: 'Paid',
    deliveryStatusName: 'Fulfilled' }, transaction: { realPayAmount: { value: '7.20', currency: 'EUR' } },
    itemList: [{ quantity: 1 }, { quantity: 2 }] }] } };
}

test('北京跨年、闰年按含当天90个自然日计算', () => {
  assert.deepEqual(window90(Date.parse('2025-12-31T16:00:00Z')), { start: '2025-10-04', end: '2026-01-01', until: '2026-01-02' });
  assert.equal(window90(Date.parse('2024-03-01T00:00:00Z')).start, '2023-12-03');
});

test('亚马逊偏移、Shopify闭区间、金额不按件重复累加', async () => {
  const calls = [];
  const batch = await download((platform, body) => { calls.push(body); return reading(platform, body); });
  assert.equal(calls.length, 27);
  assert.equal(calls[0].start_date, batch.range.start);
  assert.equal(calls[13].offset, 1);
  assert.equal(calls.at(-1).endDate, `${batch.range.end} 23:59:59`);
  assert.equal(batch.rows.length, 3);
  const order = batch.rows[2];
  assert.equal(order.order_no, 'GR1');
  assert.equal(order.online_order_no, '999');
  assert.equal(order.item_count, 3);
  assert.equal(order.status_code, 'shipped');
  assert.equal(order.paid_amount, '7.20');
});

test('重复、空平台、缺页、其他平台均拒绝入库', async () => {
  await assert.rejects(download((p,b) => reading(p,{...b,offset:0})), /重复/);
  await assert.rejects(download(() => ({ data: [], total: 0 })), /全部为空/);
  await assert.rejects(download(() => ({ data: [], total: 1 })), /分页/);
  await assert.rejects(download((p,b) => {
    const res = reading(p,b);
    if (res.data.list?.length) res.data.list[0].order.platformCode = '10005';
    return res;
  }), /非目标平台/);
});

test('缺单不删，写入失败回滚并释放锁', async () => {
  for (const missing of [true,false]) {
    const calls = [];
    const db = { beginTransaction: async () => {}, rollback: async () => calls.push('rollback'),
      async query(sql) {
        calls.push(sql);
        if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
        if (sql.includes('FOR UPDATE')) return [missing ? [{ platform:'shopify', order_no:'GR0', shop_name:'Grxplore', order_time:window90().end }] : []];
        if (sql.startsWith('DELETE')) return [{ affectedRows: 0 }];
        if (sql.startsWith('INSERT')) throw new Error('模拟写入失败');
      } };
    await assert.rejects(replaceSnapshot(db, await download(reading), true), missing ? /未在新批次/ : /模拟写入失败/);
    assert.equal(calls.some(x => x.startsWith('DELETE')), !missing);
    assert.equal(calls.at(-2),'rollback');
    assert.match(calls.at(-1),/RELEASE_LOCK/);
  }
});

test('正式模式只替换近90天内本批次匹配的领星订单', async () => {
  const batch = await download(reading);
  const matching = { ...batch.rows[0], id: 10, source: 'lingxing-api' };
  const excluded = { ...matching, id: 11, order_no: 'unshipped@21', status_code: 'paid' };
  const scopedQueries = [];
  let committed = false;
  const db = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => assert.fail('不应回滚'),
    async query(sql, params) {
      if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [];
      if (sql.startsWith('INSERT')) return [{ affectedRows: batch.rows.length }];
      scopedQueries.push({ sql, params });
      if (sql.includes('FOR UPDATE')) return [[matching, excluded]];
      if (sql.startsWith('DELETE')) return [{ affectedRows: 1 }];
      return [[...batch.rows, excluded]];
    },
  };
  const result = await replaceSnapshot(db, batch, true, { recentOnly: true });
  assert.equal(result.applied, true);
  assert.equal(result.old, 1);
  assert.equal(committed, true);
  assert.equal(scopedQueries.length, 3);
  for (const { sql, params } of scopedQueries) {
    assert.match(sql, /platform IN \('amazon','shopify'\)/);
    assert.match(sql, /IN \('lingxing-api','lingxing-excel'\)/);
    assert.match(sql, /order_time >= \? AND order_time < \?/);
    if (sql.startsWith('DELETE')) {
      assert.match(sql, /AND id IN \(\?\)/);
      assert.deepEqual(params, [batch.range.start, batch.range.until, [matching.id]]);
    } else {
      assert.deepEqual(params, [batch.range.start, batch.range.until]);
    }
  }
});

test('临时表验证实际替换、重复运行和事务回滚（不触碰真实订单）', { skip: process.env.LX_TEMP_TEST !== '1' }, async () => {
  require('../config/load-env');
  const env = process.env;
  assert.equal(env.DB_HOST, '127.0.0.1');
  const db = await require('mysql2/promise').createConnection({ host:env.DB_HOST, port:env.DB_PORT, user:env.DB_USER,
    password:env.DB_PASSWORD,database:env.DB_NAME,dateStrings:true });
  try {
    await db.query('CREATE TEMPORARY TABLE lx_temp_orders LIKE orders');
    const isolated = { query: (sql,args) => db.query(sql.replace(/(FROM|INTO) orders\b/g,'$1 lx_temp_orders'), args),
      beginTransaction: () => db.beginTransaction(), commit: () => db.commit(), rollback: () => db.rollback() };
    await db.query(`INSERT INTO lx_temp_orders (platform,shop_name,order_no,order_time,raw_data) VALUES
      ('shopify','Grxplore','old','2010-01-01',JSON_OBJECT('source','lingxing-excel')),
      ('shopify','Grxplore','csv','2010-01-01',JSON_OBJECT('source','shopify')),
      ('jd','JD','jd1','2010-01-01',JSON_OBJECT('source','jushuitan'))`);
    const before = await replaceSnapshot(isolated, await download(reading));
    assert.equal(before.old,1);
    await replaceSnapshot(isolated, await download(reading),true);
    await replaceSnapshot(isolated, await download(reading),true);
    const fetch = async () => (await db.query('SELECT id,order_no FROM lx_temp_orders ORDER BY order_no'))[0];
    const saved = await fetch();
    assert.deepEqual(saved.map(r=>r.order_no),['A0@21','A1@21','csv','GR1','jd1']);
    const batch = await download(reading);
    batch.rows.push({...batch.rows[2],order_no:'csv'});
    await assert.rejects(replaceSnapshot(isolated,batch,true), {code:'ER_DUP_ENTRY'});
    assert.deepEqual(await fetch(),saved);
  } finally { await db.end(); }
});

test('亚马逊正负退款统一为正数且保留原值，异常金额拒绝导入', async () => {
  const withRefund = value => download((platform, body) => {
    const result = reading(platform, body);
    if (platform === 'amazon' && result.data.length) result.data[0].refund_amount = value;
    return result;
  });
  for (const value of ['-1.20', '1.20']) {
    const { rows } = await withRefund(value);
    const row = rows.find(order => order.platform === 'amazon');
    assert.equal(row.refund_amount, '1.20');
    assert.equal(JSON.parse(row.raw_data).order.refund_amount, value);
  }
  await assert.rejects(withRefund('--1.20'), /金额格式异常/);
});

test('只允许已取消、未发货且无金额的亚马逊订单件数为零', async () => {
  const zero = (status, amount, shipped = 0) => download((platform, body) => {
    const result = reading(platform, body);
    if (platform === 'amazon' && result.data.length) Object.assign(result.data[0], {
      order_status: status, order_total_amount: amount, item_list: [{ quantity_ordered: 0, quantity_shipped: shipped }]
    });
    return result;
  });
  const { rows } = await zero('Canceled', '0');
  const cancelled = rows.find(row => row.platform === 'amazon');
  assert.equal(cancelled.item_count, 0);
  assert.equal(cancelled.status_code, 'cancelled');
  assert.equal(cancelled.paid_amount, null);
  await assert.rejects(zero('Shipped', '0'), /总数异常/);
  await assert.rejects(zero('Canceled', '1.20'), /总数异常/);
  await assert.rejects(zero('Canceled', '0', 1), /总数异常/);
});

test('亚马逊跨店同号保留原线上单号，内部按店铺区分', async () => {
  const { rows } = await download((platform, body) => {
    const result = reading(platform, body);
    if (platform === 'amazon' && body.offset === 1) Object.assign(result.data[0], {
      amazon_order_id: 'A0', sid: 22, seller_name: 'AMZ2'
    });
    return result;
  });
  const amazon = rows.filter(row => row.platform === 'amazon');
  assert.deepEqual(amazon.map(row => row.order_no), ['A0@21', 'A0@22']);
  assert.deepEqual(amazon.map(row => row.online_order_no), ['A0', 'A0']);
});

test('本地同步保留亚马逊支付已授权的待发货订单，不把订单总额认作实付', async () => {
  const { rows } = await download((platform, body) => {
    const result = reading(platform, body);
    if (platform === 'amazon' && result.data.length) result.data[0].order_status = 'Unshipped';
    return result;
  });
  const order = rows.find(row => row.platform === 'amazon');
  assert.equal(order.status_code, 'paid');
  assert.equal(order.total_amount, '2.40');
  assert.equal(order.paid_amount, null);
});

function shopifyBatch(change) {
  return download((platform, body) => {
    const result = reading(platform, body);
    if (platform === 'shopify' && result.data.list.length) change(result.data.list[0]);
    return result;
  });
}

test('独立站保留负向实付与折扣，不把零件数的已取消订单当作待发货', async () => {
  const { rows } = await shopifyBatch(row => {
    Object.assign(row.order, { stdOrderStatusName: '已取消', deliveryStatusName: 'Unfulfilled', orderStatusName: 'paid/unfulfilled' });
    row.itemList = [{ quantity: 0 }];
    row.transaction.realPayAmount.value = '-9.10';
    row.transaction.productDiscount = { currency: 'EUR', value: '-10.00' };
  });
  const result = rows.find(row => row.platform === 'shopify');
  assert.equal(result.status_code, 'cancelled');
  assert.equal(result.item_count, 0);
  assert.equal(result.paid_amount, '-9.10');
  assert.equal(result.discount_amount, '-10.00');
  assert.equal(result.refund_amount, null);
  await assert.rejects(shopifyBatch(row => { row.itemList = [{ quantity: 0 }]; }), /总数异常/);
  await assert.rejects(shopifyBatch(row => { row.transaction.realPayAmount.value = '--1'; }), /金额格式异常/);
  await assert.rejects(shopifyBatch(row => { row.transaction.realPayAmount.permit = false; }), /无读取权限/);
});

test('仅首次从独立站 Excel 切换到接口美元口径时允许整组更新，保留原币并阻止混币退款', async () => {
  const previous = { id: 123, platform: 'shopify', shop_name: 'Grxplore', order_no: 'GR1', currency: 'EUR',
    total_amount: '9.00', paid_amount: '9.00', refund_amount: '0.00', source: 'lingxing-excel' };
  const db = { beginTransaction: async () => {}, rollback: async () => {}, async query(sql) {
    if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('FOR UPDATE')) return [[previous]];
  }};
  const fresh = () => shopifyBatch(row => { row.transaction.realPayAmount.currency = 'USD'; });
  const batch = await fresh();
  await replaceSnapshot(db, batch);
  const order = batch.rows.find(row => row.platform === 'shopify');
  assert.equal(order.currency, 'USD');
  assert.equal(order.paid_amount, '7.20');
  assert.deepEqual(JSON.parse(order.raw_data).excelFinancials, { currency: 'EUR', total_amount: '9.00', paid_amount: '9.00' });
  previous.refund_amount = '1.00';
  await assert.rejects(replaceSnapshot(db, await fresh()), /币种变动/);
  previous.refund_amount = '0.00'; previous.source = 'lingxing-api';
  await assert.rejects(replaceSnapshot(db, await fresh()), /币种变动/);
  previous.currency = 'USD'; previous.excelFinancials = JSON.parse(order.raw_data).excelFinancials;
  const repeated = await fresh();
  await replaceSnapshot(db, repeated);
  assert.deepEqual(JSON.parse(repeated.rows.find(row => row.platform === 'shopify').raw_data).excelFinancials, previous.excelFinancials);
});

test('超长买家留言保留原文，列表备注不拆分多字节字符', async () => {
  const message = '单'.repeat(511) + '📦发货';
  const { rows } = await shopifyBatch(row => { row.order.buyerMessage = message; });
  const order = rows.find(row => row.platform === 'shopify');
  assert.equal(order.remark, '单'.repeat(511) + '📦');
  assert.equal(JSON.parse(order.raw_data).order.buyerMessage, message);
});

test('正式下载以店铺和平台编号关联原币，拆单重复支付只取一次，同名补发不参与', async () => {
  function batchWith(payments, amount = '82.55') {
    return download((platform, body) => {
      if (platform === 'payments') {
        assert.deepEqual(body.platform_order_names, ['GR1']);
        const list = payments.map(([id, currency, value]) => ({
          store_id: '21', platform_info: [{ platform_order_name: 'GR1', platform_order_no: id, platform_code: '10002' }],
          payment_info: value == null ? null : [{ platform_order_no: id, currency, payment_amount: value }],
        }));
        return { data: { total: list.length, list: list.slice(body.offset, body.offset + 1) } };
      }
      const result = reading(platform, body);
      const entry = result.data.list?.[0];
      if (entry) {
        Object.assign(entry.order, { storeId: '21', uniqueOrderNo: '21#999' });
        entry.transaction.realPayAmount = { currency: 'USD', value: amount };
        entry.transaction.productDiscount = { currency: 'USD', value: '-20.64' };
      }
      return result;
    }, undefined, { shippedOnly: true });
  }
  const payment = ['999', 'EUR', '75.260000'];
  const batch = await batchWith([payment, payment, ['GR1', 'USD', '0']]);
  const order = batch.rows.at(-1);
  assert.equal(order.currency, 'EUR');
  assert.equal(order.paid_amount, '75.26');
  assert.equal(order.total_amount, '75.26');
  assert.equal(order.discount_amount, null);
  assert.equal(JSON.parse(order.raw_data).transaction.realPayAmount.value, '82.55');
  await assert.rejects(batchWith([payment, ['999', 'EUR', '91']]), /支付原币冲突/);
  await assert.rejects(batchWith([['GR1', 'USD', '0']]), /支付记录缺失/);
  const refund = await batchWith([['999', 'USD', '164.980000']], '110.99');
  assert.equal(refund.rows.at(-1).paid_amount, '110.99');
  const zero = await batchWith([['999', 'USD', null]], '0');
  assert.equal(zero.rows.at(-1).paid_amount, '0.00');
});

test('写后复核逐单检查金额、币种、状态和时间，识别等笔数差异', async () => {
  const batch = await download(reading);
  const stored = structuredClone(batch.rows);
  const db = { beginTransaction: async () => {}, rollback: async () => {}, async query(sql) {
    if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('FOR UPDATE')) return [stored];
  }};
  const verify = () => replaceSnapshot(db, structuredClone(batch), false, { recentOnly: true, verify: true });
  assert.equal((await verify()).verified, 3);
  for (const [field, value] of Object.entries({ paid_amount: '0.00', total_amount: '9.99', currency: 'GBP',
    status_code: 'cancelled', order_time: '2026-10-01 00:00:00' })) {
    stored[0][field] = value;
    await assert.rejects(verify(), /核对失败|币种变动/);
    stored[0] = { ...batch.rows[0] };
  }
});

test('每日批次同时接收已发货和已付款待发货，排除待付款、取消和部分发货', async () => {
  const batch = await download((platform, body) => {
    if (platform === 'payments') {
      return { data: { total: 1, list: [{ store_id: '21',
        platform_info: [{ platform_order_name: 'GR1', platform_order_no: '999', platform_code: '10002' }],
        payment_info: [{ platform_order_no: '999', currency: 'EUR', payment_amount: '7.20' }],
      }] } };
    }
    const result = reading(platform, body);
    if (platform === 'amazon') {
      assert.deepEqual(body.order_status, ['Shipped', 'Unshipped']);
      if (body.offset) result.data[0].order_status = 'Unshipped';
    } else if (result.data.list.length) {
      const entry = result.data.list[0];
      Object.assign(entry.order, { storeId: '21', uniqueOrderNo: '21#999', deliveryStatusName: 'Unfulfilled' });
      for (const status of [{ paymentStatusName: 'Pending' }, { stdOrderStatusName: '已取消' },
        { deliveryStatusName: 'Partial fulfilled' }, { paymentStatusName: 'Refunded' }]) {
        result.data.list.push({ ...entry, order: { ...entry.order, ...status } });
      }
      result.data.total = result.data.list.length;
    }
    return result;
  }, undefined, { daily: true });
  assert.deepEqual(batch.rows.map(row => row.status_code), ['shipped', 'paid', 'paid']);
  assert.equal(batch.rows[1].paid_amount, null);
  assert.equal(batch.rows[2].paid_amount, '7.20');
  const db = { beginTransaction: async () => {}, rollback: async () => {}, async query(sql) {
    if (sql.includes('information_schema')) return [[{ ENGINE: 'InnoDB' }]];
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('FOR UPDATE')) return [batch.rows];
  }};
  const verify = () => replaceSnapshot(db, batch, false, { recentOnly: true, verify: true });
  assert.deepEqual((await verify()).paid, { amazon: 1, shopify: 1 });
  batch.rows[1].status_code = 'shipped';
  await assert.rejects(verify(), /不符合范围/);
});
