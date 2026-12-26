const { randomInt, randomUUID, createHmac } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const { appClient, api } = require('./feishu-client');

const schemas = new WeakMap();
function ensureAccounts(db) {
  if (!schemas.has(db)) schemas.set(db, db.query(`CREATE TABLE IF NOT EXISTS erp_employee_accounts (
    user_id INT UNSIGNED PRIMARY KEY, member_key CHAR(64) CHARACTER SET ascii NOT NULL UNIQUE,
    recipient VARCHAR(128) NOT NULL, active TINYINT NOT NULL DEFAULT 1,
    initial_password TINYINT NOT NULL DEFAULT 1, session_version INT NOT NULL DEFAULT 0,
    challenge CHAR(36), code_hash CHAR(64), sent_at DATETIME, attempts INT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(e => { schemas.delete(db); throw e; }));
  return schemas.get(db);
}

function issues(people) {
  const seen = new Set(), duplicates = new Set();
  for (const p of people) {
    const no = p.employeeNo?.toLowerCase();
    if (seen.has(no)) duplicates.add(no);
    seen.add(no);
  }
  return people.map(p => !p.employeeNo ? '缺少工号' : p.employeeNo.length > 50 || /[\s\x00-\x1f]/.test(p.employeeNo) ? '工号格式异常' :
    duplicates.has(p.employeeNo.toLowerCase()) ? '工号重复' : p.inactive ? '飞书未激活或冻结' : '');
}

// Login identities are independent of editable product permission links. Never infer ownership from a name.
async function provision(db, people) {
  await ensureAccounts(db);
  const errors = issues(people);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [managed] = await conn.query('SELECT a.*, u.username FROM erp_employee_accounts a LEFT JOIN users u ON u.id=a.user_id FOR UPDATE');
    const byKey = new Map(managed.map(a => [a.member_key, a]));
    const retained = new Set();
    for (const [i, p] of people.entries()) {
      if (errors[i]) continue;
      const prior = byKey.get(p.memberKey);
      const [taken] = await conn.query('SELECT id FROM users WHERE username=? OR email=?', [p.employeeNo, p.employeeNo]);
      if (taken.some(u => u.id !== prior?.user_id)) continue;
      if (prior) {
        if (!prior.username) continue;
        retained.add(prior.user_id);
        if (prior.username !== p.employeeNo) {
          await conn.query('UPDATE users SET username=? WHERE id=?', [p.employeeNo, prior.user_id]);
        }
        await conn.query('UPDATE erp_employee_accounts SET active=1, recipient=? WHERE user_id=?', [p.recipient, prior.user_id]);
      } else {
        const hash = await bcrypt.hash('123456', 10);
        const [result] = await conn.query("INSERT INTO users (username,password,real_name,role,status) VALUES (?,?,?,'user',1)", [p.employeeNo, hash, p.name]);
        await conn.query('INSERT INTO erp_employee_accounts (user_id,member_key,recipient) VALUES (?,?,?)', [result.insertId, p.memberKey, p.recipient]);
      }
    }
    for (const account of managed) {
      if (!account.username) await conn.query('DELETE FROM erp_employee_accounts WHERE user_id=?', [account.user_id]);
      else if (account.active && !retained.has(account.user_id)) {
        await conn.query('UPDATE erp_employee_accounts SET active=0, session_version=session_version+1, code_hash=NULL WHERE user_id=?', [account.user_id]);
      }
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

async function describeAccounts(db, people) {
  if (!people.length) return;
  await ensureAccounts(db);
  const [rows] = await db.query('SELECT a.member_key,a.active,u.username,u.status FROM erp_employee_accounts a JOIN users u ON u.id=a.user_id');
  const accounts = new Map(rows.map(a => [a.member_key, a]));
  const errors = issues(people);
  people.forEach((p, i) => {
    const a = accounts.get(p.memberKey);
    p.accountIssue = errors[i] || (!a ? '未开通，请同步或核对账号占用' : !a.active || a.username !== p.employeeNo ? '工号变更或冲突，请核对' : !a.status ? '已停用' : '');
  });
}

// Only super-admin lists call this helper. Neither hashes nor recovery data are returned.
async function accountDetails(db, accounts) {
  if (!accounts.length) return;
  await ensureAccounts(db);
  const [rows] = await db.query('SELECT user_id,member_key,active,initial_password FROM erp_employee_accounts WHERE user_id IN (?)', [accounts.map(a => a.id)]);
  if (!rows.length) return;
  const { members } = await require('./sales-teams.service').readSnapshot(db, 'company') || {};
  const people = new Map(members?.people.map(p => [p.memberKey, p]));
  const byId = new Map(rows.map(r => [r.user_id, r]));
  for (const user of accounts) {
    const link = byId.get(user.id);
    if (!link) continue;
    user.employee_active = link.active;
    user.initial_password = link.initial_password;
    user.employee_department = people.get(link.member_key)?.departments.map(i => members.departments[i]?.name || '公司直属').join('、');
  }
}

function resetHandlers(db, secret, env = process.env, post = fetch) {
  const digest = (challenge, code) => createHmac('sha256', secret).update(`${challenge}:${code}`).digest('hex');
  const valid = no => typeof no === 'string' && no.length > 0 && no.length <= 50;
  const join = 'erp_employee_accounts a JOIN users u ON u.id=a.user_id';
  const eligible = "u.username=? AND u.status=1 AND a.active=1 AND u.role <> 'super_admin'";
  const fresh = `${eligible} AND a.code_hash IS NOT NULL AND a.sent_at > NOW() - INTERVAL 5 MINUTE`;
  async function checkCode(username, code, purpose) {
    if (!valid(username) || typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
    const [[row]] = await db.query(`SELECT a.challenge FROM ${join} WHERE ${fresh} AND a.attempts<5`, [username]);
    if (!row || !row.challenge.startsWith(purpose[0])) return null;
    const [attempt] = await db.query(`UPDATE ${join} SET a.attempts=a.attempts+1 WHERE ${fresh} AND a.challenge=? AND a.attempts<5`, [username, row.challenge]);
    return attempt.affectedRows ? { challenge: row.challenge, hash: digest(row.challenge, code) } : null;
  }
  async function verifyLogin(user, code) {
    const verified = await checkCode(user.username, code, 'login');
    if (!verified) return false;
    const [result] = await db.query(`UPDATE ${join} SET a.code_hash=NULL WHERE ${fresh}
      AND a.user_id=? AND a.session_version=? AND a.challenge=? AND a.code_hash=?`,
      [user.username, user.id, user.session_version, verified.challenge, verified.hash]);
    return result.affectedRows === 1;
  }
  async function send(req, res, next) {
    const username = req.body?.username;
    const done = () => res.json({ code: 200, message: '如工号已开通，验证码将通过飞书发送。' });
    if (!valid(username)) return done();
    try {
      await ensureAccounts(db);
      const login = req.body.purpose === 'login';
      const uuid = randomUUID();
      const challenge = (login ? 'l' : 'r') + uuid.slice(1), code = String(randomInt(100000, 1000000));
      const [result] = await db.query(`UPDATE ${join} SET a.challenge=?,a.code_hash=?,a.sent_at=NOW(),a.attempts=0
        WHERE ${eligible} AND (a.sent_at IS NULL OR a.sent_at <= NOW() - INTERVAL 60 SECOND)`, [challenge, digest(challenge, code), username]);
      if (!result.affectedRows) return done();
      const [[row]] = await db.query(`SELECT recipient FROM erp_employee_accounts WHERE challenge=?`, [challenge]);
      if (!row) return done();
      const call = appClient(post, env.FEISHU_SKU_APP_ID, env.FEISHU_SKU_APP_SECRET, wait);
      const sent = await call(`${api}/im/v1/messages?receive_id_type=open_id`, {
        receive_id: row.recipient, msg_type: 'text', uuid,
        content: JSON.stringify({ text: `ERP ${login ? '登录' : '账号重置'}验证码：${code}，5 分钟内有效。请勿转发，非本人操作请忽略。` })
      });
      if (!sent.ok) {
        await db.query('UPDATE erp_employee_accounts SET code_hash=NULL WHERE challenge=?', [challenge]);
        console.warn('飞书验证码发送失败', sent.reason);
      }
      return done();
    } catch (e) { next(e); }
  }
  async function reset(req, res, next) {
    const { username, code, password } = req.body || {};
    const invalid = () => res.status(400).json({ code: 400, message: '验证码错误或已失效，请重新获取' });
    if (!valid(username) || typeof code !== 'string' || !/^\d{6}$/.test(code)) return invalid();
    if (typeof password !== 'string' || password.trim().length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ code: 400, message: '新密码至少 8 位，最多 72 字节' });
    }
    try {
      await ensureAccounts(db);
      const verified = await checkCode(username, code, 'reset');
      if (!verified) return invalid();
      const { challenge, hash } = verified;
      const passwordHash = await bcrypt.hash(password, 10);
      const [result] = await db.query(`UPDATE ${join} SET u.password=?, a.code_hash=NULL, a.initial_password=0,
        a.session_version=a.session_version+1 WHERE ${fresh} AND a.challenge=? AND a.code_hash=?`, [passwordHash, username, challenge, hash]);
      if (!result.affectedRows) return invalid();
      return res.json({ code: 200 });
    } catch (e) { next(e); }
  }
  return { send, reset, verifyLogin };
}
module.exports = { ensureAccounts, issues, provision, describeAccounts, resetHandlers, accountDetails };
