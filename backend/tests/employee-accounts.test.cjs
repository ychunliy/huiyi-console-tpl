const { test } = require('node:test');
const assert = require('node:assert/strict');
const { issues, provision, resetHandlers } = require('../services/employee-accounts');
const bcrypt = require('bcryptjs');

test('保留前导零，跳过重复、缺失、冻结和被占用的工号，不覆盖旧密码', async () => {
  const people = ['001','002','003','a','A','','004'].map((employeeNo, i) => ({ employeeNo, memberKey: String(i), recipient: 'fake', name: '同名', inactive: i === 6 }));
  assert.deepEqual(issues(people).slice(3), ['工号重复','工号重复','缺少工号','飞书未激活或冻结']);
  const inserts = [];
  const conn = { beginTransaction() {}, commit() {}, rollback() {}, release() {}, async query(sql, args) {
    if (sql.includes('FOR UPDATE')) return [[{ user_id: 2, member_key: '1', username: '002' }]];
    if (sql.startsWith('SELECT id')) return [args[0] === '001' ? [] : [{id: Number(args[0])}]];
    if (sql.startsWith('INSERT INTO users')) inserts.push(args);
    assert.doesNotMatch(sql, /UPDATE users SET password/);
    return [{insertId: 1}];
  }};
  await provision({query: async () => [], getConnection: async () => conn}, people);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][0], '001');
  assert.ok(await bcrypt.compare('123456', inserts[0][1]));
});

test('飞书验证码发送给绑定成员，密码重置校验并消耗验证码', async () => {
  let challenge, hash, code, password;
  const db = {async query(sql, args) {
    if (sql.startsWith('CREATE')) return [];
    if (sql.includes('SET a.challenge=')) [challenge, hash] = args;
    if (sql.startsWith('SELECT recipient')) return [[{recipient:'test-member'}]];
    if (sql.startsWith('SELECT a.challenge')) return [hash ? [{challenge}] : []];
    if (sql.includes('SET a.code_hash=NULL')) {
      if (args[4] !== hash) return [{affectedRows:0}];
      hash = null;
    }
    if (sql.includes('SET u.password')) {
      assert.match(sql, /a.code_hash=NULL/);
      if (args[3] !== hash) return [{affectedRows:0}];
      password = args[0]; hash = null;
    }
    return [{affectedRows:1}];
  }};
  const handlers = resetHandlers(db, 'test', {}, async (url, opts) => {
    if (url.includes('/messages')) {
      const msg = JSON.parse(opts.body);
      assert.equal(msg.receive_id, 'test-member');
      code = JSON.parse(msg.content).text.match(/\d{6}/)[0];
    }
    return {ok:true,json:async()=>({code:0,tenant_access_token:'fake',expire:3600})};
  });
  const body = { username:'001', password:'new-password' };
  const res = {status(){return this;},json(data){return data.code;}};
  assert.equal(await handlers.send({body},res,assert.fail),200);
  body.code = '000000';
  assert.equal(await handlers.reset({body},res,assert.fail),400);
  body.code = code;
  assert.equal(await handlers.reset({body},res,assert.fail),200);
  assert.ok(await bcrypt.compare(body.password,password));
  assert.equal(await handlers.reset({body},res,assert.fail),400);
  const previous = password;
  body.purpose = 'login';
  await handlers.send({body},res,assert.fail);
  body.code = code;
  assert.equal(await handlers.reset({body},res,assert.fail),400);
  const user = {username:body.username,id:1,session_version:0};
  assert.equal(await handlers.verifyLogin(user,'000000'),false);
  assert.equal(await handlers.verifyLogin(user,code),true);
  assert.equal(await handlers.verifyLogin(user,code),false);
  assert.equal(password,previous);
});
