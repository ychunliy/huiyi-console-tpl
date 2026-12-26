const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const jwt = require('jsonwebtoken');

test('ERP 登录签发的凭证有效期为 3 天，使用现有认证密钥', async () => {
  const secret = 'test-only-jwt-secret-do-not-use-in-production';
  const user = { id: 1, username: 'test-admin', password: 'test-hash', status: 1, role: 'admin', department_id: null };
  const controller = {};
  const source = fs.readFileSync(path.join(__dirname, '../controllers/users.controller.js'), 'utf8');
  vm.runInNewContext(source, {
    exports: controller,
    console,
    require(name) {
      if (name === '../services/employee-accounts') return { ensureAccounts: async () => {} };
      if (name === '../config/db') return { async query(sql) { return sql.startsWith('SELECT') ? [[user]] : [{}]; } };
      if (name === 'bcryptjs') return { compare: async () => true };
      if (name === 'jsonwebtoken') return jwt;
      if (name === '../middleware/auth') return { JWT_SECRET: secret };
      if (name === '../services/access.service') return { getModules: async () => ['home', 'materials'] };
      throw new Error(`Unexpected import: ${name}`);
    }
  });
  let status, body;
  await controller.login({ body: { username: 'test-admin', password: 'test-password' } }, {
    status(code) { status = code; return this; },
    json(value) { body = value; }
  });
  assert.equal(status, 200);
  const token = jwt.verify(body.data.token, secret);
  assert.equal(token.exp - token.iat, 3 * 24 * 60 * 60);
  assert.equal(token.id, user.id);
  assert.equal(token.role, user.role);
  assert.throws(() => jwt.verify(body.data.token, 'different-test-secret'));
});
