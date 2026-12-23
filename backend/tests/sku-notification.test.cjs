const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { checkSkuAudience, createSkuNotifier } = require('../services/sku-notification.service');

const env = {
  APP_ENV: 'staging',
  FEISHU_SKU_WEBHOOK: 'https://open.feishu.cn/open-apis/bot/v2/hook/example-only',
  FEISHU_SKU_SECRET: 'test-secret'
};
const success = () => Response.json({ code: 0 });
const sleep = async () => {};

test('飞书 SKU 通知仅发送截图中的紫色卡片，支持签名和自定义链接', async () => {
  const sent = [];
  const post = async (url, request) => {
    assert.equal(url, env.FEISHU_SKU_WEBHOOK);
    assert.equal(request.redirect, 'error');
    assert.equal(request.method, 'POST');
    sent.push(JSON.parse(request.body));
    return success();
  };
  const notify = createSkuNotifier(env, { post, sleep });
  assert.equal(await notify({ cost: 'sensitive', username: 'private' }), true);
  const { timestamp, sign, ...payload } = sent[0];
  assert.match(timestamp, /^\d{10}$/);
  assert.equal(sign, createHmac('sha256', timestamp + '\ntest-secret').update('').digest('base64'));
  assert.deepEqual(payload, {
    msg_type: 'interactive',
    card: {
      schema: '2.0',
      header: { template: 'purple', title: { tag: 'plain_text', content: 'SKU表格已更新' } },
      body: { elements: [
        { tag: 'markdown', content: '请按需查看' }, { tag: 'hr' },
        { tag: 'markdown', content: '来自 [ERP后台-产品管理](https://erp-test.geeksdom.com.cn/products)' }
      ] }
    }
  });
  const url = 'https://example.feishu.cn/base/abc?table=xyz&view=001';
  await createSkuNotifier({ ...env, FEISHU_SKU_SECRET: '', FEISHU_SKU_URL: url }, { post })();
  assert.equal(sent[1].sign, undefined);
  assert.equal(sent[1].card.body.elements[2].content, `来自 [ERP后台-产品管理](${url})`);
});

test('未配置或无效的机器人地址禁用发送，不泄露凭据', async () => {
  const logs = [];
  let count = 0;
  for (const config of [{}, { ...env, FEISHU_SKU_WEBHOOK: 'https://example.com/example-only' },
    { ...env, FEISHU_SKU_URL: env.FEISHU_SKU_WEBHOOK }]) {
    const notify = createSkuNotifier(config, { post: () => count++, log: message => logs.push(message) });
    assert.equal(await notify(), false);
  }
  assert.equal(count, 0);
  assert.equal(logs.length, 2);
  assert.doesNotMatch(logs.join(''), /example-only|test-secret/);
});

test('限流和网络错误有限重试；拒绝签名不重试；失败不影响队列后续任务', async () => {
  const logs = [];
  const responses = [Response.json({ code: 11232 }), new Response(null, { status: 503 }), success(),
    Response.json({ code: 19021, msg: env.FEISHU_SKU_SECRET }), null, null, null, success()];
  const post = async () => {
    const response = responses.shift();
    if (!response) throw new Error(env.FEISHU_SKU_WEBHOOK);
    return response;
  };
  const notify = createSkuNotifier(env, { post, sleep, log: message => logs.push(message) });
  assert.deepEqual(await Promise.all([notify(), notify(), notify(), notify()]), [true, false, false, true]);
  assert.equal(responses.length, 0);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /19021/);
  assert.doesNotMatch(logs.join(''), /example-only|test-secret/);
});

test('产品新增、修改、删除成功后各发一次，空修改、校验失败、无权限、找不到记录不发', async () => {
  const dbPath = require.resolve('../config/db');
  const botPath = require.resolve('../services/sku-notification.service');
  const events = [];
  let result;
  const db = { async query(sql) {
    if (sql.startsWith('CREATE TABLE')) return [[]];
    if (sql.includes('SELECT target_type, rules_json')) return [[]];
    if (sql.includes('FROM product_field_account_links')) return [[]];
    if (sql.startsWith('SELECT')) return [[{ department_id: sql.includes('users') ? 2 : 1 }]];
    events.push(sql.split(' ')[0]);
    return [result];
  } };
  const bot = require(botPath);
  const original = bot.notifySkuUpdated;
  const savedDb = require.cache[dbPath];
  require.cache[dbPath] = { exports: db };
  bot.notifySkuUpdated = (...args) => { events.push(args); return new Promise(() => {}); };
  const products = require('../controllers/products.controller');
  const series = require('../controllers/product-series.controller');
  bot.notifySkuUpdated = original;
  if (savedDb) require.cache[dbPath] = savedDb;
  else delete require.cache[dbPath];

  const req = { params: { id: 12 }, user: { id: 2, role: 'super_admin' }, body: { sku: '001', productName: '测试' } };
  const res = { status(code) { this.code = code; return this; }, json() {} };
  result = { insertId: 12, affectedRows: 1, changedRows: 1 };
  await products.addProduct(req, res);
  await products.updateProduct(req, res);
  await products.deleteProduct(req, res);
  assert.deepEqual(events, ['INSERT', ['create'], 'UPDATE', ['update'], 'DELETE', ['delete']]);
  events.length = 0;
  result = { affectedRows: 1, changedRows: 0 };
  await products.updateProduct(req, res);
  result = { affectedRows: 0 };
  await products.deleteProduct(req, res);
  assert.equal(res.code, 404);
  await products.updateProduct(req, res);
  assert.equal(res.code, 404);
  await products.addProduct({ ...req, body: {} }, res);
  assert.equal(res.code, 400);
  await products.deleteProduct({ ...req, user: { role: 'admin', id: 2 } }, res);
  assert.equal(res.code, 403);
  assert.deepEqual(events, ['UPDATE', 'DELETE', 'UPDATE']);

  // Historical unnamed SKUs may stay unnamed. An unchanged form must not even issue UPDATE.
  events.length = 0;
  const current = { sku: '001', product_name: null, department_id: 1, brand_package_image: null };
  db.query = async (sql, params) => {
    if (sql.startsWith('SELECT')) return [[current]];
    events.push(params[0]);
    return [{ affectedRows: 1, changedRows: 1 }];
  };
  const legacy = { ...req, body: { sku: '001', productName: '', brandPackageImage: '[]' } };
  await products.addProduct(legacy, res);
  assert.equal(res.code, 400);
  await products.updateProduct(legacy, res);
  assert.equal(res.code, 200);
  await products.updateProduct({ ...legacy, body: { ...legacy.body, sku: ' ' } }, res);
  assert.equal(res.code, 400);
  await products.updateProduct({ ...legacy, user: { role: 'admin', department_id: 2 } }, res);
  assert.equal(res.code, 403);
  assert.deepEqual(events, []);
  await products.updateProduct({ ...legacy, body: { ...legacy.body, color: '牛油果绿' } }, res);
  assert.deepEqual(events, [{ color: '牛油果绿' }, ['update']]);
  await products.updateProduct(req, res);
  assert.deepEqual(events.slice(2), [{ product_name: '测试' }, ['update']]);
  current.product_name = '测试';
  events.length = 0;
  await products.updateProduct(legacy, res);
  assert.equal(res.code, 400);
  await products.updateProduct(req, res);
  assert.equal(res.code, 200);
  assert.deepEqual(events, []);

  events.length = 0;
  db.query = async sql => {
    if (sql.includes('SELECT id, name')) return [[{ id: 12, name: 'old' }]];
    if (sql.startsWith('SELECT')) return [[]];
    return [{ affectedRows: 18 }];
  };
  await series.updateSeries({ ...req, body: { name: 'new' } }, res);
  assert.deepEqual(events, [['update', 18]]);
});

const personal = {
  FEISHU_SKU_APP_ID: 'cli_test', FEISHU_SKU_APP_SECRET: 'app-private',
  FEISHU_SKU_RECIPIENT: 'receiver@example.com'
};
const tokenUrl = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal';
const messageUrl = 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=';
const tokenResponse = (token = 'private-token') => Response.json({ code: 0, tenant_access_token: token, expire: 7200 });

test('连续操作时群和私聊分别按顺序显示操作及条数，不混用卡片', async () => {
  const group = [], direct = [];
  const post = async (url, req) => {
    if (url === tokenUrl) return tokenResponse();
    const body = JSON.parse(req.body);
    if (url === env.FEISHU_SKU_WEBHOOK) group.push(body.card);
    else direct.push(JSON.parse(body.content));
    return success();
  };
  const notify = createSkuNotifier({ ...env, ...personal }, { post, sleep });
  await Promise.all([notify('create'), notify('update'), notify('delete'), notify('update', 18)]);
  assert.deepEqual(group.map(card => card.body.elements[0].content), [
    '新增了 1 条产品信息，请按需查看。',
    '修改了 1 条产品信息，请按需查看。',
    '删除了 1 条产品信息，请按需查看。',
    '修改了 18 条产品信息，请按需查看。'
  ]);
  assert.deepEqual(direct, group);
});

test('同一次更新分别送达群和指定个人，卡片一致，私聊凭证缓存且不混用群签名', async () => {
  const calls = [];
  const post = async (url, req) => {
    calls.push({ url, auth: req.headers.Authorization, body: JSON.parse(req.body) });
    return url === tokenUrl ? tokenResponse() : success();
  };
  const notify = createSkuNotifier({ ...env, ...personal }, { post, sleep });
  assert.deepEqual(await Promise.all([notify(), notify()]), [true, true]);
  const group = calls.filter(c => c.url === env.FEISHU_SKU_WEBHOOK);
  const direct = calls.filter(c => c.url === messageUrl + 'email');
  assert.equal(group.length, 2);
  assert.equal(direct.length, 2);
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.find(c => c.url === tokenUrl).body, { app_id: 'cli_test', app_secret: 'app-private' });
  assert.ok(group[0].body.sign);
  assert.equal(group[0].auth, undefined);
  assert.doesNotMatch(JSON.stringify(group), /app-private|receiver@example|private-token/);
  assert.equal(direct[0].auth, 'Bearer private-token');
  assert.equal(direct[0].body.receive_id, personal.FEISHU_SKU_RECIPIENT);
  assert.equal(direct[0].body.msg_type, 'interactive');
  assert.deepEqual(JSON.parse(direct[0].body.content), group[0].body.card);
  assert.ok(direct[0].body.uuid);
  assert.notEqual(direct[0].body.uuid, direct[1].body.uuid);
});

test('私聊试发不会访问群地址，凭证失效后刷新，重试复用相同 uuid', async () => {
  const calls = [];
  let tokens = 0;
  const post = async (url, req) => {
    if (url === tokenUrl) return tokenResponse('token' + ++tokens);
    calls.push({ url, auth: req.headers.Authorization, body: JSON.parse(req.body) });
    if (calls.length === 1) return Response.json({ code: 99991663 }, { status: 400 });
    if (calls.length === 2) throw new Error('timeout');
    return success();
  };
  const notify = createSkuNotifier({ ...env, ...personal, FEISHU_SKU_RECIPIENT: 'ou_example' },
    { post, sleep, channel: 'personal' });
  assert.equal(await notify(), true);
  assert.equal(tokens, 2);
  assert.deepEqual(calls.map(c => c.auth), ['Bearer token1', 'Bearer token2', 'Bearer token2']);
  assert.ok(calls.every(c => c.url === messageUrl + 'open_id' && c.body.receive_id === 'ou_example'));
  assert.equal(new Set(calls.map(c => c.body.uuid)).size, 1);
});

test('试发不回退到另一通道，无效的私聊配置不阻止群通知，反之亦然', async () => {
  const calls = [];
  const logs = [];
  const opts = { sleep, log: msg => logs.push(msg), post: async url => {
    calls.push(url);
    return url === tokenUrl ? tokenResponse() : success();
  } };
  const config = { ...env, ...personal };
  assert.equal(await createSkuNotifier(env, { ...opts, channel: 'personal' })(), false);
  assert.equal(await createSkuNotifier(personal, { ...opts, channel: 'group' })(), false);
  assert.equal(await createSkuNotifier(config, { ...opts, channel: 'typo' })(), false);
  assert.deepEqual(calls, []);
  assert.equal(await createSkuNotifier(config, { ...opts, channel: 'group' })(), true);
  assert.equal(await createSkuNotifier({ ...config, FEISHU_SKU_RECIPIENT: 'oc_not_a_user' }, opts)(), true);
  assert.deepEqual(calls, [env.FEISHU_SKU_WEBHOOK, env.FEISHU_SKU_WEBHOOK]);
  assert.equal(await createSkuNotifier({ ...config, FEISHU_SKU_WEBHOOK: 'invalid' }, opts)(), true);
  assert.deepEqual(calls.slice(2), [tokenUrl, messageUrl + 'email']);
  assert.doesNotMatch(logs.join(''), /oc_not_a_user|receiver@example|app-private|test-secret/);
});

test('应用鉴权失败不会重发群消息，群失败也不会重发私聊，日志不含敏感信息', async () => {
  for (const failed of [tokenUrl, env.FEISHU_SKU_WEBHOOK]) {
    const calls = [];
    const logs = [];
    const post = async url => {
      calls.push(url);
      if (url === failed) return Response.json({ code: 10003, msg: 'app-private private-token receiver@example.com' });
      return url === tokenUrl ? tokenResponse() : success();
    };
    const notify = createSkuNotifier({ ...env, ...personal }, { post, sleep, log: msg => logs.push(msg) });
    assert.equal(await notify(), false);
    assert.equal(calls.filter(url => url === env.FEISHU_SKU_WEBHOOK).length, 1);
    assert.equal(calls.filter(url => url === tokenUrl).length, 1);
    assert.equal(calls.filter(url => url === messageUrl + 'email').length, failed === tokenUrl ? 0 : 1);
    assert.match(logs.join(''), /10003/);
    assert.doesNotMatch(logs.join(''), /app-private|private-token|receiver@example|example-only/);
  }
});

const audience = { ...env, ...personal, FEISHU_SKU_MEMBER_CHAT_ID: 'oc_example' };
const page = (ids, extra = {}) => Response.json({ code: 0, data: {
  items: ids.map(member_id => ({ member_id_type: 'open_id', member_id })), has_more: false, ...extra
} });

test('群成员分页去重，入群和退群后重新获取；每次群卡片仅发一次，逐人私聊', async () => {
  const pages = [page(['ou_one', 'ou_two'], { has_more: true, page_token: 'next+/=' }),
    page(['ou_two', 'ou_three']), page(['ou_three', 'ou_four'])];
  const queries = [], cards = [], groups = [];
  const post = async (url, req) => {
    if (url === tokenUrl) return tokenResponse();
    if (url === env.FEISHU_SKU_WEBHOOK) groups.push(JSON.parse(req.body));
    else if (req.method === 'GET') {
      queries.push({ url: new URL(url), req });
      return pages.shift();
    } else cards.push(JSON.parse(req.body));
    return success();
  };
  const notify = createSkuNotifier(audience, { post, sleep });
  assert.deepEqual(await Promise.all([notify(), notify()]), [true, true]);
  assert.equal(groups.length, 2);
  assert.deepEqual(queries.map(q => q.url.searchParams.get('page_token')), [null, 'next+/=', null]);
  for (const { url, req } of queries) {
    assert.equal(url.pathname, '/open-apis/im/v1/chats/oc_example/members');
    assert.equal(url.searchParams.get('member_id_type'), 'open_id');
    assert.equal(req.headers.Authorization, 'Bearer private-token');
    assert.equal(req.body, undefined);
  }
  assert.deepEqual(cards.map(c => c.receive_id), ['ou_one','ou_two','ou_three','ou_three','ou_four']);
  assert.equal(new Set(cards.map(c => c.uuid)).size, 5);
  for (const c of cards) assert.deepEqual(JSON.parse(c.content), groups[0].card);
});

test('个人名单去重，单人拒收不影响其余成员，限流只重试当事人', async () => {
  const cards = [], logs = [];
  const post = async (url, req) => {
    if (url === tokenUrl) return tokenResponse();
    const card = JSON.parse(req.body);
    cards.push(card);
    if (cards.length === 1) return Response.json({ code: 230001 });
    if (cards.length === 2) return Response.json({ code: 230020 });
    return success();
  };
  const notify = createSkuNotifier({ ...personal, APP_ENV: 'production', FEISHU_SKU_RECIPIENT: 'ou_a, ou_b，ou_a;ou_c' },
    { post, sleep, log: msg => logs.push(msg) });
  assert.equal(await notify(), false);
  assert.deepEqual(cards.map(c => c.receive_id), ['ou_a','ou_b','ou_b','ou_c']);
  assert.equal(cards[1].uuid, cards[2].uuid);
  assert.match(logs.join(''), /2\/3.*230001/);
  assert.doesNotMatch(logs.join(''), /ou_a|private-token/);
});

test('群成员读取受限、分页异常或失败时不私发，不回退到单人，不影响群通知', async () => {
  for (const last of [page(['ou_one'], { trigger_security_conf_limit: true }),
    page(['ou_two'], { has_more: true, page_token: 'repeat' }), Response.json({ code: 99991672 })]) {
    const requests = [], logs = [];
    const pages = [page(['ou_one'], { has_more: true, page_token: 'repeat' }), last];
    const post = async (url, req) => {
      if (url === tokenUrl) return tokenResponse();
      if (req.method === 'GET') return pages.shift();
      requests.push(url);
      return success();
    };
    const notify = createSkuNotifier(audience, { post, sleep, log: msg => logs.push(msg) });
    assert.equal(await notify(), false);
    assert.deepEqual(requests, [env.FEISHU_SKU_WEBHOOK]);
    assert.equal(pages.length, 0);
    assert.match(logs.join(''), /获取私聊名单失败/);
  }
});

test('私聊试发绝不读取群名单或发送多人；目标群 ID 无效不回退到其他人', async () => {
  const requests = [];
  const opts = { channel: 'personal', sleep, log: () => {}, post: async (url, req) => {
    requests.push(url);
    return url === tokenUrl ? tokenResponse() : success();
  } };
  for (const value of ['', 'ou_a,ou_b', 'ou_a,invalid']) {
    assert.equal(await createSkuNotifier({ ...audience, FEISHU_SKU_RECIPIENT: value }, opts)(), false);
  }
  assert.equal(await createSkuNotifier({ ...personal, APP_ENV: 'production', FEISHU_SKU_MEMBER_CHAT_ID: 'wrong' },
    { ...opts, channel: 'both' })(), false);
  assert.deepEqual(requests, []);
  assert.equal(await createSkuNotifier({ ...audience, FEISHU_SKU_RECIPIENT: 'ou_me' }, opts)(), true);
  assert.deepEqual(requests, [tokenUrl, messageUrl + 'open_id']);
});

test('只核对业务群人数：无群 ID 不联网，有群 ID 只鉴权和分页读取，不返回名单或发送消息', async () => {
  const calls = [];
  const pages = [page(['ou_a', 'ou_b'], { has_more: true, page_token: 'next' }), page(['ou_b', 'ou_c'])];
  const post = async (url, req) => {
    calls.push([req.method, new URL(url).pathname]);
    return url === tokenUrl ? tokenResponse() : pages.shift();
  };
  assert.equal((await checkSkuAudience(personal, { post, sleep })).ok, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await checkSkuAudience(audience, { post, sleep }), { ok: true, count: 3 });
  assert.deepEqual(calls, [
    ['POST', new URL(tokenUrl).pathname],
    ['GET', '/open-apis/im/v1/chats/oc_example/members'],
    ['GET', '/open-apis/im/v1/chats/oc_example/members']
  ]);
});

test('本地及未知环境即使同时配置群和名单，也只私聊本人；不读取群、不允许群试发', async () => {
  for (const APP_ENV of [undefined, 'local', 'development', 'prodution']) {
    const config = { ...audience, APP_ENV, NODE_ENV: 'production', FEISHU_SKU_RECIPIENT: 'ou_me' };
    const requests = [];
    const opts = { sleep, log: () => {}, post: async (url, req) => {
      requests.push([url, JSON.parse(req.body).receive_id]);
      return url === tokenUrl ? tokenResponse() : success();
    } };
    assert.equal(await createSkuNotifier(config, opts)(), true);
    assert.equal(await createSkuNotifier(config, { ...opts, channel: 'group' })(), false);
    for (const value of ['', 'ou_me,ou_other', 'oc_group']) {
      assert.equal(await createSkuNotifier({ ...config, FEISHU_SKU_RECIPIENT: value }, opts)(), false);
    }
    assert.deepEqual(requests, [[tokenUrl, undefined], [messageUrl + 'open_id', 'ou_me']]);
  }
});

test('正式环境业务变更同时通知群和群成员，不额外发送给测试收件人', async () => {
  const sent = [];
  const post = async (url, req) => {
    if (url === tokenUrl) return tokenResponse();
    if (req.method === 'GET') return page(['ou_a', 'ou_b']);
    sent.push(url === env.FEISHU_SKU_WEBHOOK ? 'group' : JSON.parse(req.body).receive_id);
    return success();
  };
  const notify = createSkuNotifier({ ...audience, APP_ENV: 'production', FEISHU_SKU_RECIPIENT: 'ou_me' }, { post, sleep });
  assert.equal(await notify(), true);
  assert.deepEqual(sent.sort(), ['group', 'ou_a', 'ou_b']);
});
