const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const ExcelJS = require('exceljs');
const { fields } = require('../config/product-fields.json');
const { accessFor, baseline, saveProfile } = require('../services/product-field-access');
const { saveGroupScope } = require('../services/product-permission-groups');

const user = { id: 18, department_id: 6, role: 'user', modules: ['products'] };
const admin = { ...user, role: 'admin' };
const superAdmin = { id: 1, role: 'super_admin' };

function fixture() {
  const profiles = new Map([['department:5', { cost_1: 'download' }]]);
  const links = new Map();
  const groupProfiles = new Map();
  const scopes = new Map();
  const org = { departments: [], people: [] };
  const products = [
    { id: 14, department_id: 6, sku: '0014', product_name: '示例', usd_price: 29.99, cost_1: 8.5 },
    { id: 15, department_id: 9, sku: '0015', product_name: '另一部门' }
  ];
  const queries = [];
  const notifications = [];
  const db = { async query(sql, args = []) {
    queries.push({ sql, args });
    if (sql.startsWith('CREATE TABLE')) return [[]];
    if (sql.startsWith('SELECT member_key FROM product_field_account_links')) {
      return [links.has(args[0]) ? [{ member_key: links.get(args[0]) }] : []];
    }
    if (sql.startsWith('SELECT members_json')) return [[{ members_json: JSON.stringify(org) }]];
    if (sql.startsWith('SELECT group_id, scope_json')) {
      return [[...scopes].map(([group_id, scope]) => ({ group_id, scope_json: JSON.stringify(scope) }))];
    }
    if (sql.startsWith('INSERT INTO product_field_group_scopes')) {
      scopes.set(args[0], JSON.parse(args[1]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM product_field_group_scopes')) {
      scopes.delete(args[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("SELECT 'group' AS target_type")) {
      return [args[0].flatMap(id => groupProfiles.has(id) ? [{ target_id: id, rules_json: JSON.stringify(groupProfiles.get(id)) }] : [])];
    }
    if (sql.startsWith('INSERT INTO product_field_group_profiles')) {
      groupProfiles.set(args[0], JSON.parse(args[1]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT target_type, rules_json')) {
      const [accountId, departmentId] = args;
      return [[['department', departmentId], ['account', accountId]].flatMap(([type, id]) => {
        const rules = profiles.get(type + ':' + id);
        return rules ? [{ target_type: type, rules_json: JSON.stringify(rules) }] : [];
      })];
    }
    if (sql.startsWith('SELECT id FROM departments')) return [args[0] === 6 ? [{ id: 6 }] : []];
    if (sql.startsWith('SELECT id FROM users')) return [args[0] === user.id ? [{ id: user.id }] : []];
    if (sql.startsWith('INSERT INTO product_field_profiles')) {
      profiles.set(args[0] + ':' + args[1], JSON.parse(args[2]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM product_field_profiles')) {
      profiles.delete(args[0] + ':' + args[1]);
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM products p WHERE p.id = ?') || sql === 'SELECT * FROM products WHERE id = ?') {
      return [products.filter(product => product.id === Number(args[0]))];
    }
    if (sql.includes('FROM products p')) {
      assert.match(sql, /p.department_id = \(SELECT department_id FROM users WHERE id = \?\)/);
      assert.equal(args[0], user.id);
      if (sql.startsWith('SELECT COUNT(*)')) return [[{ total: 1 }]];
      // Return an unprojected row on purpose to verify response whitelisting too.
      return [[products[0]]];
    }
    if (sql.startsWith('UPDATE products SET')) {
      Object.assign(products.find(product => product.id === Number(args[1])), args[0]);
      return [{ affectedRows: 1, changedRows: 1 }];
    }
    throw new Error('Unexpected test query: ' + sql);
  } };
  return { db, profiles, products, queries, notifications, links, groupProfiles, org };
}

function controllers({ db, notifications }) {
  const files = ['../config/db', '../services/sku-notification.service',
    '../controllers/products.controller', '../controllers/export.controller'].map(p => require.resolve(p));
  const previous = files.map(p => require.cache[p]);
  require.cache[files[0]] = { exports: db };
  require.cache[files[1]] = { exports: { notifySkuUpdated: reason => notifications.push(reason) } };
  delete require.cache[files[2]];
  delete require.cache[files[3]];
  try { return { ...require(files[2]), ...require(files[3]) }; }
  finally {
    files.forEach((file, index) => {
      if (previous[index]) require.cache[file] = previous[index];
      else delete require.cache[file];
    });
  }
}

function response() {
  return {
    code: 200, headers: {},
    status(code) { this.code = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

test('字段权限按账号覆盖直属部门；空方案不继承；清除方案恢复部门或默认', async () => {
  const { db, profiles, queries } = fixture();
  const initial = await accessFor(db, user);
  assert.deepEqual(new Set(initial.visible), new Set(Object.keys(baseline)));
  assert.deepEqual(initial.download, []);
  assert.equal(initial.canEdit, false);
  assert.deepEqual(queries.find(q => q.sql.startsWith('SELECT target_type, rules_json')).args, [18, 6]);

  await saveProfile(db, 'department', '6', 1, { sku: 'download', cost_1: 'hidden', usd_price: 'view' });
  assert.deepEqual(profiles.get('department:6'), { sku: 'download', usd_price: 'view' });
  assert.deepEqual((await accessFor(db, user)).download, ['sku']);
  assert.equal((await accessFor(db, { ...user, department_id: null })).download.length, 0);
  await saveProfile(db, 'account', '18', 1, { product_name: 'view' });
  assert.deepEqual((await accessFor(db, user)).visible, ['product_name']);
  await saveProfile(db, 'account', '18', 1, {});
  assert.deepEqual((await accessFor(db, user)).visible, []);
  await saveProfile(db, 'account', '18', 1, null);
  assert.deepEqual((await accessFor(db, user)).download, ['sku']);
  await saveProfile(db, 'department', '6', 1, null);
  assert.deepEqual(await accessFor(db, user), initial);

  const before = queries.length;
  const full = await accessFor(db, superAdmin);
  assert.deepEqual(full.visible, Object.keys(fields));
  assert.deepEqual(full.download, full.visible);
  assert.equal(full.canManageSeries, true);
  assert.equal(queries.length, before);
  assert.equal(queries.filter(q => q.sql.startsWith('CREATE TABLE')).length, 1);
});

test('保存拒绝无效字段、级别、目标和超级管理员账户', async () => {
  const { db, queries } = fixture();
  for (const rules of [undefined, [], { unsafe_column: 'view' }, { sku: 'edit' }, JSON.parse('{"__proto__":"download"}')]) {
    await assert.rejects(saveProfile(db, 'account', '18', 1, rules), { status: 400 });
  }
  await assert.rejects(saveProfile(db, 'role', '18', 1, {}), { status: 400 });
  await assert.rejects(saveProfile(db, 'account', '-1', 1, {}), { status: 400 });
  assert.equal(queries.length, 0);
  await assert.rejects(saveProfile(db, 'account', '1', 1, {}), { status: 404 });
  assert.match(queries[0].sql, /role <> 'super_admin'/);
  assert.equal(queries.length, 1);
});

test('列表和详情不返回隐藏成本或售价，也不能用不可见字段筛选', async () => {
  const data = fixture();
  const { getProducts, getProductById } = controllers(data);
  data.profiles.set('department:6', { sku: 'view' });
  const list = response();
  await getProducts({ user, query: { keyword: '0014' } }, list);
  assert.equal(list.code, 200);
  assert.deepEqual(list.payload.data.list, [{ id: 14, sku: '0014' }]);
  assert.equal(list.headers['Cache-Control'], 'private, no-store');
  const query = data.queries.at(-1).sql;
  assert.match(query, /p.sku LIKE \?/);
  assert.doesNotMatch(query, /cost_1|usd_price|product_name/);

  for (const requested of [{ currency: 'USD', minPrice: '1' }, { series: 'Air' }, { productStatus: '在线产品' }]) {
    const blocked = response();
    await getProducts({ user, query: requested }, blocked);
    assert.equal(blocked.code, 403);
    assert.match(data.queries.at(-1).sql, /FROM product_field_account_links/);
  }
  const detail = response();
  await getProductById({ user, params: { id: 14 }, query: {} }, detail);
  assert.equal(detail.code, 200);
  assert.deepEqual(detail.payload.data, { id: 14, sku: '0014' });
  assert.doesNotMatch(data.queries.at(-1).sql, /cost_1|usd_price|product_name/);
  const otherDepartment = response();
  await getProductById({ user, params: { id: 15 }, query: {} }, otherDepartment);
  assert.equal(otherDepartment.code, 403);

  data.profiles.set('account:18', {});
  const noFields = response();
  await getProducts({ user, query: {} }, noFields);
  assert.deepEqual(noFields.payload.data.list, []);
  assert.equal(noFields.payload.data.total, 0);
  assert.match(data.queries.at(-1).sql, /FROM product_field_profiles/);
});

test('产品 Excel 只包含可下载列；只有查看权限时不可导出', async () => {
  const data = fixture();
  const { exportProducts } = controllers(data);
  const request = { user, query: {} };
  const blocked = response();
  await exportProducts(request, blocked);
  assert.equal(blocked.code, 403);
  data.profiles.set('department:6', { sku: 'download', product_name: 'view', usd_price: 'view' });
  const res = new PassThrough();
  const chunks = [];
  res.setHeader = () => {};
  res.on('data', chunk => chunks.push(chunk));
  await exportProducts(request, res);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks));
  const sheet = workbook.worksheets[0];
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['SKU']);
  assert.deepEqual(sheet.getRow(2).values.slice(1), ['0014']);
  assert.match(data.queries.at(-1).sql, /^SELECT p.`sku` FROM/);
});

test('保留原编辑权限；管理员可改可见字段，不能覆盖隐藏字段', async () => {
  const data = fixture();
  const { updateProduct } = controllers(data);
  data.profiles.set('department:6', { product_name: 'view' });
  const req = { user: admin, params: { id: 14 }, body: { productName: '改名', cost1: 1 } };
  const blocked = response();
  await updateProduct(req, blocked);
  assert.equal(blocked.code, 403);
  const blockedUser = response();
  await updateProduct({ ...req, user, body: { productName: '改名' } }, blockedUser);
  assert.equal(blockedUser.code, 403);
  assert.equal(data.products[0].product_name, '示例');
  const allowed = response();
  await updateProduct({ ...req, body: { productName: '改名' } }, allowed);
  assert.equal(allowed.code, 200);
  assert.equal(data.products[0].product_name, '改名');
  assert.equal(data.products[0].cost_1, 8.5);
  assert.equal(data.products[0].usd_price, 29.99);
  assert.deepEqual(data.notifications, ['update']);
});

test('已确认关联的账号随飞书调组、离职和跨组变化，不取旧部门的价格权限', async () => {
  const { db, profiles, links, org } = fixture();
  profiles.set('department:6', { cost_1: 'download' });
  const overseas = '营销中心 / 销售事业部 / GR销售 / GR海外代理销售';
  const domestic = '营销中心 / 销售事业部 / GR销售 / GR国内代理销售';
  const memberKey = 'a'.repeat(64);
  org.departments.push({ path: overseas }, { path: domestic });
  org.people.push({ memberKey, name: '同名', departments: [0] }, { memberKey: 'b'.repeat(64), name: '同名', departments: [0] });
  links.set(user.id, memberKey);
  await saveProfile(db, 'group', '3', 1, { sku: 'download', usd_price: 'download' });
  await saveProfile(db, 'group', '4', 1, { sku: 'view', china_retail_price: 'download' });
  await assert.rejects(saveProfile(db, 'group', '17', 1, {}), { status: 404 });
  assert.deepEqual(new Set((await accessFor(db, user)).download), new Set(['sku', 'usd_price']));
  org.people[0].departments = [0, 1];
  assert.deepEqual((await accessFor(db, user)).visible, ['sku']);
  assert.deepEqual((await accessFor(db, user)).download, []);
  org.people[0].departments = [1];
  assert.deepEqual((await accessFor(db, user)).download, ['china_retail_price']);
  org.people[0].inactive = true;
  assert.deepEqual((await accessFor(db, user)).download, []);
  org.people.splice(0, 1); // Same name is not authorization.
  assert.deepEqual((await accessFor(db, user)).download, []);
  profiles.set('account:18', { product_name: 'view' });
  assert.deepEqual((await accessFor(db, user)).visible, ['product_name']);
});

test('自定义组范围用于实际授权，保留个人方案优先，恢复范围不清除字段方案', async () => {
  const { db, profiles, links, org, queries } = fixture();
  const memberKey = 'a'.repeat(64);
  const path = '其他事业部 / 项目组';
  const overseas = '营销中心 / 销售事业部 / GR销售 / GR海外代理销售';
  org.departments.push({ path: overseas }, { path }, { path: path + ' / 测试组' });
  org.people.push({ memberKey, name: '同名', departments: [2] });
  links.set(user.id, memberKey);
  const rule = { sku: 'view', usd_price: 'download' };
  await saveProfile(db, 'group', '3', 1, rule);
  const checked = () => accessFor(db, user).then(access => access.download);
  assert.deepEqual(await checked(), []);
  const scope = { departments: [{ path, includeChildren: true }], includeMembers: [], excludeMembers: [] };
  const before = queries.length;
  await saveGroupScope(db, '3', scope, 1);
  assert.deepEqual(await checked(), ['usd_price']);
  await saveGroupScope(db, '3', { ...scope, excludeMembers: [memberKey] }, 1);
  assert.deepEqual(await checked(), []);
  await saveGroupScope(db, '3', { departments: [], includeMembers: [memberKey], excludeMembers: [] }, 1);
  assert.deepEqual(await checked(), ['usd_price']);
  assert(queries.slice(before).every(({ sql }) => !/^(?:INSERT|UPDATE|DELETE).*\b(?:users|departments|product_field_group_profiles|product_field_account_links)\b/.test(sql)));
  org.people[0].inactive = true;
  assert.deepEqual(await checked(), []);
  org.people[0].inactive = false;
  profiles.set('account:18', { product_name: 'view' });
  assert.deepEqual((await accessFor(db, user)).visible, ['product_name']);
  profiles.delete('account:18');
  await saveGroupScope(db, '3', null, 1);
  assert.deepEqual(await checked(), []);
  org.people[0].departments = [0];
  assert.deepEqual(await checked(), ['usd_price']);
});
