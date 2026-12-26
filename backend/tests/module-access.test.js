const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const secret = 'module-access-test-secret';
function load(file, imports) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    module, exports: module.exports, console, process: { env: { JWT_SECRET: secret } },
    require(name) { if (name in imports) return imports[name]; throw new Error(`Unexpected import: ${name}`); }
  });
  return module.exports;
}
function response() {
  return { statusCode: 200, body: null, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
}
const service = load('services/access.service.js', { '../config/db': {} });
test('素材角色仅开放素材和登录信息；所有其他业务接口与编码路径均无法借用权限', () => {
  const allowed = service.DEFAULTS.material_admin;
  for (const endpoint of ['/products', '/tasks', '/orders', '/b2b-orders', '/departments', '/roles', '/access/users', '/export/products', '/douyin/products']) {
    assert.equal(service.moduleForRequest(endpoint, 'GET').some(key => allowed.includes(key)), false, endpoint);
  }
  assert.deepEqual(Array.from(service.moduleForRequest('/media-admin/assets', 'GET')), ['materials']);
  assert.deepEqual(Array.from(service.moduleForRequest('/media-admin/%68%35-accounts/abc/password', 'POST')), ['h5_accounts']);
  assert.equal(service.moduleForRequest('/users/me', 'GET'), null);
  assert.equal(service.moduleForRequest('/users/me/profile/', 'PUT'), null);
});
test('撤回权限与停用账号会对原有 JWT 立即生效，忽略令牌中的旧角色', async () => {
  const user = { id: 8, username: 'Material', role: 'material_admin', department_id: null, status: 1 };
  let modules = ['materials', 'h5_accounts'];
  const auth = load('middleware/auth.js', {
    '../services/employee-accounts': { ensureAccounts: async () => {} }, jsonwebtoken: jwt, '../config/db': { query: async () => [[{ ...user }]] },
    '../services/access.service': { getModules: async () => modules }
  });
  const token = jwt.sign({ id: user.id, role: 'super_admin' }, secret);
  const check = async () => {
    const req = { headers: { authorization: `Bearer ${token}` } }, res = response(); let passed = false;
    await auth.verifyToken(req, res, () => { passed = true; });
    return { req, res, passed };
  };
  let result = await check();
  assert.equal(result.passed, true);
  assert.equal(result.req.user.role, 'material_admin');
  assert.deepEqual(result.req.user.modules, modules);
  modules = [];
  result = await check(); assert.deepEqual(result.req.user.modules, []);
  user.status = 0;
  result = await check(); assert.equal(result.passed, false); assert.equal(result.res.statusCode, 401);
});
test('全局模块检查禁止直接调用其他接口、伪造身份与未知接口', () => {
  const gate = load('middleware/module-access.js', {
    './auth': { verifyToken(req, res, next) { req.user = { role: 'material_admin', modules: ['materials'] }; next(); } },
    '../services/access.service': service
  });
  for (const [endpoint, status] of [['/media-admin/assets', 200], ['/media-admin/product-options', 200],
    ['/media-admin/h5-accounts', 403], ['/media-admin/%68%35-accounts', 403], ['/products', 403], ['/unknown', 403]]) {
    let passed = false; const res = response();
    gate({ path: endpoint, method: 'GET' }, res, () => { passed = true; });
    assert.equal(res.statusCode, status, endpoint); assert.equal(passed, status === 200);
  }
});
test('未授权自定义角色默认无模块，超级管理员始终保留权限管理', () => {
  assert.equal(service.DEFAULTS.super_admin.includes('permissions'), true);
  for (const role of ['admin', 'dept_admin', 'user', 'material_admin']) assert.equal(service.DEFAULTS[role].includes('permissions'), false);
  assert.equal(service.moduleForRequest('/products', 'POST').includes('home'), false);
});

test('店铺数据须有统计模块权限，且只读有权访问的订单来源', async () => {
  assert.deepEqual(Array.from(service.moduleForRequest('/shop-stats', 'GET')), ['shop_stats']);
  const controller = load('controllers/shop-stats.controller.js', {
    '../config/db': {}, '../services/shop-stats.service': {
      parseOptions: query => query, readShopStats: async (db, opts, sources) => Array.from(sources)
    }
  });
  const request = async (modules, platform = 'all', role = 'user') => {
    const res = { ...response(), set() {} };
    await controller.getShopStats({ query: { platform }, user: { modules, role } }, res);
    return res;
  };
  assert.equal((await request(['shop_stats'])).statusCode, 403);
  assert.equal((await request(['orders'], 'b2b')).statusCode, 403);
  assert.equal((await request(['b2b_orders'], 'shopify')).statusCode, 403);
  assert.deepEqual((await request(['orders'])).body.data, ['orders']);
  assert.deepEqual((await request(['b2b_orders'])).body.data, ['b2b_orders']);
  assert.deepEqual((await request([], 'all', 'super_admin')).body.data, ['orders', 'b2b_orders']);
});
