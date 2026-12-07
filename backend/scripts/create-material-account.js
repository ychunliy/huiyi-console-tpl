// Run against the intended environment; the requested initial password is supplied via env.
const db = require('../config/db');
const bcrypt = require('bcryptjs');
const { ensureAccess } = require('../services/access.service');

async function run() {
  await ensureAccess();
  const [existing] = await db.query('SELECT id, role FROM users WHERE username=?', ['Material']);
  if (existing.length) {
    if (existing[0].role !== 'material_admin') throw new Error('Material already exists with another role; no account was changed.');
    console.log('Material already exists; its password and permissions were preserved.');
    return;
  }
  const password = process.env.MATERIAL_INITIAL_PASSWORD;
  if (!password || password.length < 6) throw new Error('Set MATERIAL_INITIAL_PASSWORD before creating the account.');
  const [departments] = await db.query("SELECT id FROM departments ORDER BY (name='无部门') DESC, id LIMIT 1");
  const hash = await bcrypt.hash(password, 10);
  await db.query(`INSERT INTO users (username, password, real_name, department_id, role, status)
    VALUES (?, ?, ?, ?, ?, 1)`, ['Material', hash, '素材管理员', departments[0]?.id || null, 'material_admin']);
  console.log('Material account created with material_admin role.');
}
if (require.main === module) run().then(() => process.exit(0)).catch(error => {
  console.error(error.message); process.exit(1);
});
module.exports = run;
