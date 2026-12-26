const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salesTeams, readSnapshot, targets } = require('../services/sales-teams.service');
const { syncDirectory, fetchDirectory, salesMembers } = require('../services/feishu-directory.service');
const { buildReport, parseOptions } = require('../services/shop-stats.service');
const snapshot = { members: { 销售事业部: ['陈琳'], GR海外代理销售: ['甲'], GR国内代理销售: ['乙'] } };

test('靖庆哲的 U9 订单归到飞书的靖哲，名单只显示一次，归属冲突时待核对', () => {
  const directory = structuredClone(snapshot);
  directory.members.GR海外代理销售.push('靖哲', '靖庆哲');
  const teams = salesTeams(directory);
  assert.equal(teams.resolve('靖哲'), 'GR海外代理销售');
  assert.equal(teams.resolve('靖庆哲'), 'GR海外代理销售');
  assert.deepEqual(teams.resolveMember('靖庆哲'), { name: '靖哲', group: 'GR海外代理销售' });
  const group = teams.groups.find(group => group.name === 'GR海外代理销售');
  assert.deepEqual(group.members.map(member => member.name), ['甲', '靖哲']);
  assert.deepEqual(group.members.find(member => member.name === '靖哲').orderAliases, ['靖庆哲']);
  directory.members.GR国内代理销售.push('靖庆哲');
  assert.equal(salesTeams(directory).resolve('靖庆哲'), null);
  assert.equal(salesTeams(directory).resolveMember('靖庆哲'), null);
  assert.equal(salesTeams(snapshot).resolve('靖庆哲'), null);
});

test('只统计能匹配到五组的订单，优先销售业务员；非B端视图不返回成员明细', () => {
  const b = (sales_person, clerk) => ({ sales_person, clerk, department: '内贸二组', stat_date: '2026-12-22',
    currency: 'USD', total_amount: 10, status: '已核准' });
  const rows = [b('潘文斌','陈琳'), b(' 陈琳 '), b('', '徐逸玲'), b('黄朴'), b('甲'), b('乙'), b('未标注','陈琳'), b(null)];
  const run = directory => buildReport([], rows, [], parseOptions({ platform:'b2b' }), directory);
  const r = run(snapshot);
  assert.equal(r.totals.orders, 6);
  assert.equal(r.totals.sales, 60);
  assert.equal(r.trend[0].orders, 6);
  assert.equal(r.coverage.bOrders, 6);
  assert.equal(r.statuses.find(status => status.key === 'shipped').count, 6);
  assert.equal(r.coverage.unassignedBOrders, 2);
  assert.deepEqual(Object.fromEntries(r.shopStats.map(g => [g.shopName, g.orders])), {
    MK内贸一组: 1, MK内贸二组: 2, MK外贸组: 1, GR国内代理销售: 1, GR海外代理销售: 1
  });
  assert.ok(r.shopStats.find(g => g.shopName === 'MK内贸二组').members.some(member => member.name === '陈琳'));
  const combined = buildReport([], rows, [], parseOptions({}), snapshot);
  assert.ok(combined.shopStats.every(group => !Object.hasOwn(group, 'members')));
  assert.ok(!JSON.stringify(combined).includes('陈琳'));
  assert.equal(run().shopStats.filter(g => g.pending).length, 2);
  assert.equal(run().coverage.unassignedBOrders, 4);
  assert.equal(buildReport([], rows, [], parseOptions({ platform:'tmall' }), snapshot).shopStats.length, 0);
});

test('组内销售明细与组汇总使用同样的日期、发货状态及币种，不重复计算别名', () => {
  const directory = { members: {
    GR海外代理销售: ['靖哲', '靖庆哲', '无订单', '重名', '成员甲'],
    GR国内代理销售: ['重名']
  } };
  const options = parseOptions({ platform: 'b2b', rangeDays: '7', shipping: 'shipped', currency: 'USD' }, '2026-12-24');
  const row = (sales_person, extra) => ({ sales_person, stat_date: '2026-12-24', currency: 'USD',
    total_amount: '0.10', status: '已核准', refund_amount: 0, ...extra });
  const rows = [
    row('靖哲'), row('靖庆哲', { total_amount: '0.20' }),
    row('', { clerk: '靖哲', currency: 'EUR', total_amount: 500 }),
    row('成员甲', { total_amount: null, currency: null }),
    row('靖哲', { stat_date: '2026-12-10', total_amount: 500 }),
    row('靖哲', { status: '待核准', total_amount: 500 }),
    row('靖哲', { status: '已作废', total_amount: 500 }),
    row('重名', { clerk: '靖哲', total_amount: 500 }),
    row('未归组', { clerk: '靖哲', total_amount: 500 }),
  ];
  const fx = { rates: { USD: 1, EUR: 0.8 } };
  const report = buildReport([], rows, [], options, directory, fx);
  const group = report.shopStats.find(group => group.shopName === 'GR海外代理销售');
  assert.deepEqual(group.members, [
    { name: '靖哲', orders: 3, amountOrders: 3, sales: 625.3, avgValue: 625.3 / 3 },
    { name: '无订单', orders: 0, amountOrders: 0, sales: null, avgValue: null },
    { name: '成员甲', orders: 1, amountOrders: 0, sales: null, avgValue: null },
  ]);
  for (const field of ['orders', 'amountOrders', 'sales']) {
    assert.equal(group[field], group.members.reduce((total, member) => total + (member[field] ?? 0), 0));
  }
  assert.equal(report.coverage.unassignedBOrders, 2);
  assert.equal(report.totals.sales, group.sales);
  const eur = buildReport([], rows, [], { ...options, currency: 'EUR' }, directory, fx);
  assert.equal(eur.totals.orders, report.totals.orders);
  assert.equal(eur.shopStats.find(group => group.shopName === 'GR海外代理销售').members[0].sales, 500.24);
});

test('同名或多组人员不分单，未标注的销售事业部人员不自动归组', () => {
  const teams = salesTeams({ members: { 销售事业部: ['未标注','陈琳'], GR海外代理销售: ['陈琳','甲','甲','乙'], GR国内代理销售: ['乙'] } });
  for (const name of ['陈琳','未标注','甲','乙']) assert.equal(teams.resolve(name), null);
});

const departments = targets.map((name,i) => ({name, open_department_id: 'od_'+i, parent_department_id: 'od_company'}));
const parent = {name:'营销',open_department_id:'od_company',parent_department_id:'0'};
const member = (name, i) => ({name, open_id: 'ou_'+i, email: 'ignored'});
const page = (items, more = false) => ({items, has_more: more, page_token: more ? 'next' : ''});
const env = { FEISHU_SKU_APP_ID:'fixture', FEISHU_SKU_APP_SECRET:'fixture' };
test('全员包含根部门及下级，跨部门去重，销售分组独立，整批一次保存且不保留联系方式与 ID', async () => {
  const queries = [], requests = [];
  const post = async (href, options) => {
    const url = new URL(href);
    requests.push(options.method+' '+url.pathname);
    const result = data => ({ ok:true, json:async()=>({code:0,...data}) });
    if (options.method === 'POST') return result({tenant_access_token:'test',expire:7200});
    const id = url.searchParams.get('department_id');
    const second = url.searchParams.has('page_token');
    const data = !id ? page(second ? departments.slice(1) : [departments[0],parent], !second)
      : id==='0' ? page([member('直属员工',0)])
      : id==='od_company' ? page([member('其他',2)])
      : id==='od_0' ? page([member('MK销售-陈琳',1),member('其他',2)])
      : id==='od_1' ? page([member('甲',3)], !second)
      : page([member('乙',4),{...member('离职',5),status:{is_resigned:true}}]);
    return result({data});
  };
  await syncDirectory({query:async(...args)=>queries.push(args)}, env, post, async()=>{});
  assert.equal(requests[0], 'POST /open-apis/auth/v3/tenant_access_token/internal');
  assert.equal(requests.length, 9);
  assert.ok(requests.slice(1).every(path => path.startsWith('GET /open-apis/contact/v3/')));
  assert.equal(queries.length,2);
  const params = queries[1][1];
  assert.equal(params[0], 'company');
  assert.doesNotMatch(params[1], /ignored|ou_|od_|离职/);
  const org = JSON.parse(params[1]);
  assert.equal(org.departments[0].path, '营销 / 销售事业部');
  assert.equal(org.departments[0].parent, 1);
  assert.equal(org.people.length, 5);
  assert.deepEqual(org.people.find(p=>p.name==='其他').departments, [0,1]);
  assert.equal(params[2], 'sales');
  assert.deepEqual(JSON.parse(params[3]), snapshot.members);
  org.departments[0].name = '其他';
  assert.equal(salesMembers(org), null);
});
test('未授权、缺姓名、循环层级、空名单或分页缺失均不覆盖已有名单；首次同步前报表可读', async () => {
  const db = {query:async()=>{throw Object.assign(new Error('unexpected write'), {code:'ER_NO_SUCH_TABLE'})}};
  assert.equal(await readSnapshot(db),null);
  const fake = data => async()=>({ ok:true, data:{data} });
  await assert.rejects(fetchDirectory(fake(page([]))), /可访问数据范围/);
  await assert.rejects(fetchDirectory(fake(page([],true))), /分页/);
  await assert.rejects(fetchDirectory(fake(page([{...parent, name:undefined}]))), /部门名称/);
  await assert.rejects(fetchDirectory(fake(page([{...parent, parent_department_id:'od_company'}]))), /层级/);
  await assert.rejects(fetchDirectory(async url => fake(page(url.includes('find_by_department') ? [] : [parent]))()), /未返回成员/);
  await assert.rejects(fetchDirectory(async url => fake(page(url.includes('find_by_department') ? [member('',1)] : [parent]))()), /员工姓名/);
  await assert.rejects(syncDirectory(db,env,async()=>({ok:true,json:async()=>({code:0,tenant_access_token:'test',expire:7200,data:page([])})}),async()=>{}), /可访问数据范围/);
});

test('销售事业部下的 MK销售 参与核对，跨层挂靠不重复，其他分支同名部门不参与', () => {
  const org = {
    departments: [...targets.map(name => ({ name, parent: -1 })), { name: 'MK销售', parent: 0 }, { name: 'MK销售', parent: 1 }],
    people: [
      { name: 'MK销售-陈琳', departments: [3] }, { name: 'MK销售-徐逸玲', departments: [0, 3] },
      { name: 'MK销售-黄朴', departments: [4] }, { name: '甲', departments: [1] }, { name: '乙', departments: [2] }
    ]
  };
  assert.deepEqual(salesMembers(org), { ...snapshot.members, 销售事业部: ['陈琳', '徐逸玲'] });
  org.departments.push({ name: 'MK销售', parent: 0 });
  assert.equal(salesMembers(org), null);
});
