const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const backendRequire = createRequire(path.join(__dirname, '../backend/package.json'));
const db = backendRequire('./config/db');
const jwt = backendRequire('jsonwebtoken');
const { JWT_SECRET } = backendRequire('./middleware/auth');
const { chromium } = require('C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const api = 'http://127.0.0.1:3000/api';
const site = 'http://127.0.0.1:5174';
async function request(endpoint, token, method = 'GET', body) {
  const response = await fetch(api + endpoint, { method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  return { response, data };
}
async function main() {
  const [admins] = await db.query("SELECT id, username FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
  assert.ok(admins.length);
  const adminToken = jwt.sign({ id: admins[0].id }, JWT_SECRET, { expiresIn: '10m' });
  const adminUser = (await request('/users/me', adminToken)).data.data;
  const roleResult = await request('/access/roles', adminToken);
  assert.equal(roleResult.response.status, 200);
  const materialRole = roleResult.data.data.find(role => role.name === 'material_admin');
  const login = await fetch(api + '/users/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Material', password: process.env.MATERIAL_INITIAL_PASSWORD }) });
  assert.equal(login.status, 200);
  const material = (await login.json()).data;
  assert.deepEqual(material.user.modules, ['materials', 'h5_accounts']);
  const payload = { display_name: materialRole.display_name, description: materialRole.description, modules: materialRole.modules };
  try {
    assert.equal((await request(`/access/roles/${materialRole.id}`, adminToken, 'PUT', { ...payload, modules: ['materials'] })).response.status, 200);
    assert.equal((await request('/media-admin/h5-accounts', material.token)).response.status, 403);
    assert.equal((await request('/media-admin/product-options', material.token)).response.status, 200);
  } finally {
    assert.equal((await request(`/access/roles/${materialRole.id}`, adminToken, 'PUT', payload)).response.status, 200);
  }
  const roleName = 'access_check_' + Date.now().toString().slice(-6);
  assert.equal((await request('/access/roles', adminToken, 'POST', { name: roleName, display_name: '临时权限测试', modules: ['materials'] })).response.status, 201);
  let roleId, accountId;
  try {
    roleId = (await request('/access/roles', adminToken)).data.data.find(role => role.name === roleName).id;
    assert.equal((await request(`/access/roles/${roleId}`, adminToken, 'PUT', { display_name: '临时权限测试', modules: ['permissions'] })).response.status, 400);
    assert.equal((await request(`/access/roles/${roleResult.data.data.find(r => r.name === 'super_admin').id}`, adminToken, 'PUT', { display_name: '超级管理员', modules: [] })).response.status, 400);
    const [departments] = await db.query('SELECT id FROM departments ORDER BY id LIMIT 1');
    const password = require('node:crypto').randomBytes(16).toString('hex');
    const created = await request('/access/users', adminToken, 'POST', {
      username: roleName, password, role: roleName, department_id: departments[0].id
    });
    assert.equal(created.response.status, 201);
    accountId = created.data.data.id;
    const signIn = async password => {
      const response = await fetch(api + '/users/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: roleName, password }) });
      return { status: response.status, data: await response.json() };
    };
    const signedIn = await signIn(password);
    assert.equal(signedIn.status, 200);
    assert.deepEqual(signedIn.data.data.user.modules, ['materials']);
    const token = signedIn.data.data.token;
    assert.equal((await request('/products', token)).response.status, 403);
    assert.equal((await request(`/access/roles/${roleId}`, adminToken, 'DELETE')).response.status, 409);
    assert.equal((await request(`/access/users/${accountId}`, adminToken, 'PUT', { password: password + 'new', role: 'material_admin' })).response.status, 200);
    assert.equal((await signIn(password)).status, 401);
    assert.equal((await signIn(password + 'new')).status, 200);
    assert.deepEqual((await request('/users/me', token)).data.data.modules, ['materials', 'h5_accounts']);
    assert.equal((await request(`/access/users/${accountId}/status`, adminToken, 'PUT', { status: 0 })).response.status, 200);
    assert.equal((await request('/users/me', token)).response.status, 401);
    assert.equal((await signIn(password + 'new')).status, 403);
    assert.equal((await request(`/access/users/${accountId}/status`, adminToken, 'PUT', { status: 1 })).response.status, 200);
    assert.equal((await signIn(password + 'new')).status, 200);
  } finally {
    if (accountId) assert.equal((await request(`/users/${accountId}`, adminToken, 'DELETE')).response.status, 200);
    if (roleId) assert.equal((await request(`/access/roles/${roleId}`, adminToken, 'DELETE')).response.status, 200);
  }

  await fs.mkdir(path.join(__dirname, '../test-results'), { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(site + '/login');
    await page.getByPlaceholder('请输入用户名或邮箱').fill('Material');
    await page.getByPlaceholder('请输入密码').fill(process.env.MATERIAL_INITIAL_PASSWORD);
    await page.locator('.login-btn').click();
    await page.waitForURL('**/materials');
    await page.locator('.sidebar .el-sub-menu__title').click();
    const menus = await page.locator('.sidebar .el-menu-item:visible').allTextContents();
    assert.deepEqual(menus.map(text => text.trim()), ['素材管理', '登录信息']);
    await page.screenshot({ path: path.join(__dirname, '../test-results/material-account.png') });
    await page.goto(site + '/permissions');
    await page.waitForURL('**/materials');
    await page.goto(site + '/products');
    await page.waitForURL('**/materials');
    await page.goto(site + '/h5-login-info');
    await page.waitForURL('**/h5-login-info');
    await page.getByRole('heading', { name: '登录信息', exact: true }).waitFor();
    await context.close();

    const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
    await adminContext.addInitScript(({ token, user }) => { localStorage.setItem('token', token); localStorage.setItem('userInfo', JSON.stringify(user)); }, { token: adminToken, user: adminUser });
    const adminPage = await adminContext.newPage();
    adminPage.on('pageerror', e => errors.push(e.message));
    await adminPage.goto(site + '/permissions');
    await adminPage.getByRole('heading', { name: '权限管理', exact: true }).waitFor();
    await adminPage.getByRole('button', { name: '新增账号', exact: true }).waitFor();
    await adminPage.locator('.el-table__row').filter({ hasText: 'Material' }).first().waitFor();
    await adminPage.screenshot({ path: path.join(__dirname, '../test-results/permissions-accounts.png') });
    await adminPage.getByRole('button', { name: '新增账号', exact: true }).click();
    await adminPage.getByRole('dialog', { name: '新增账号', exact: true }).getByRole('button', { name: '保存', exact: true }).click();
    await adminPage.getByText('请输入账号', { exact: true }).waitFor();
    await adminPage.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    await adminPage.getByRole('tab', { name: '角色权限', exact: true }).click();
    await adminPage.locator('.el-table__row').filter({ hasText: 'material_admin' }).getByRole('button', { name: '设置权限' }).click();
    await adminPage.getByRole('dialog', { name: '设置角色权限' }).waitFor();
    assert.equal(await adminPage.locator('.el-checkbox input:checked').count(), 2);
    await adminPage.getByRole('dialog').waitFor({ state: 'visible' });
    await adminPage.locator('.el-dialog').evaluate(element => element.getAnimations().forEach(animation => animation.finish()));
    await adminPage.waitForTimeout(350);
    await adminPage.screenshot({ path: path.join(__dirname, '../test-results/permissions-role.png') });
    await adminPage.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    await adminPage.route('**/api/departments', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '部门查询测试错误' }) }));
    await adminPage.reload();
    await adminPage.getByText('部门加载失败，请联系管理员检查；账号列表仍可查看。', { exact: true }).waitFor();
    await adminPage.locator('.el-table__row').filter({ hasText: 'Material' }).first().waitFor();
    await adminContext.close();
    assert.deepEqual(errors, []);
    console.log('PASS: real local login, API restrictions, immediate revocation, role CRUD, protected super admin, menus, page redirects and permissions editor.');
  } finally { await browser.close(); }
}
main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
