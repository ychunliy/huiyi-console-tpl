const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const backend = createRequire(path.join(process.cwd(), 'package.json'));
backend('./config/load-env');
const db = backend('./config/db');

async function run() {
  assert.equal(process.env.APP_ENV, 'production', 'Production environment is required');
  const mode = process.argv[2];
  if (mode === 'preflight') {
    for (const name of ['express', 'mysql2', 'jsonwebtoken', 'bcryptjs']) backend(name);
    await db.query('SELECT id, username, role, department_id, status FROM users LIMIT 1');
    await db.query('SELECT id, name, parent_id, sort_order, manager_id, description, status, created_at FROM departments LIMIT 1');
    await db.query('SELECT id, name, display_name, description, is_system FROM roles LIMIT 1');
    await db.query('SELECT role_id FROM role_permissions LIMIT 1');
    const [admins] = await db.query("SELECT id FROM users WHERE role='super_admin' AND status=1 LIMIT 1");
    assert.ok(admins.length, 'An enabled super administrator is required');
    const [users] = await db.query("SELECT id, role, status FROM users WHERE username='Material'");
    if (users.length) {
      assert.equal(users[0].role, 'material_admin', 'Material already exists with another role; stopped');
      assert.equal(users[0].status, 1, 'Material already exists but is disabled; stopped');
    }
    const [roles] = await db.query('SELECT * FROM roles');
    const [tables] = await db.query("SHOW TABLES LIKE 'role_access_profiles'");
    const profiles = tables.length ? (await db.query('SELECT * FROM role_access_profiles'))[0] : [];
    fs.writeFileSync(process.argv[3], JSON.stringify({ roles, profiles, materialAccount: users }, null, 2), { mode: 0o600 });
    console.log('PASS: production settings, dependencies, database and administrator');
  } else if (mode === 'initialize') {
    await backend('./scripts/create-material-account')();
    const { getModules } = backend('./services/access.service');
    assert.deepEqual(await getModules('material_admin'), ['materials', 'h5_accounts'], 'Existing material role differs; review its permissions');
    console.log('PASS: access profiles and Material account');
  } else if (mode === 'smoke') {
    const jwt = backend('jsonwebtoken');
    const { JWT_SECRET } = backend('./middleware/auth');
    const base = 'http://127.0.0.1:' + (process.env.PORT || '3000') + '/api';
    async function request(endpoint, token) {
      const result = await fetch(base + endpoint, { headers: token ? { Authorization: 'Bearer ' + token } : {}, signal: AbortSignal.timeout(15000) });
      return { status: result.status, data: await result.json() };
    }
    assert.equal((await request('/health')).data.status, 'ok');
    const [admins] = await db.query("SELECT id FROM users WHERE role='super_admin' AND status=1 ORDER BY id LIMIT 1");
    const [materials] = await db.query("SELECT id FROM users WHERE username='Material' AND role='material_admin' AND status=1");
    assert.ok(materials.length);
    const admin = jwt.sign({ id: admins[0].id }, JWT_SECRET, { expiresIn: '2m' });
    const material = jwt.sign({ id: materials[0].id }, JWT_SECRET, { expiresIn: '2m' });
    assert.equal((await request('/access/roles', admin)).status, 200);
    assert.equal((await request('/departments', admin)).status, 200, 'Administrator department list');
    assert.equal((await request('/access/users', admin)).status, 200, 'Administrator account list');
    assert.deepEqual((await request('/users/me', material)).data.data.modules, ['materials', 'h5_accounts']);
    for (const endpoint of ['/products', '/tasks', '/departments', '/access/users']) {
      assert.equal((await request(endpoint, material)).status, 403, endpoint);
    }
    for (const endpoint of ['/media-admin/product-options', '/media-admin/assets', '/media-admin/h5-accounts']) {
      assert.equal((await request(endpoint, material)).status, 200, endpoint);
    }
    console.log('PASS: production API, administrator, Material restrictions and media bridge');
  } else throw new Error('Unknown release check');
}
run().then(() => process.exit(0)).catch(error => { console.error('Release check failed:', error.message); process.exit(1); });
