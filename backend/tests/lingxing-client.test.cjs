const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { getAccessToken, createOrderReader } = require('../services/lingxing-client.service');
const config = { appId: 'test-app', appSecret: 'test-only-secret' };

function mockResponse(t, adapter) {
  const original = axios.defaults.adapter;
  t.after(() => { axios.defaults.adapter = original; });
  axios.defaults.adapter = adapter;
}

test('授权凭据仅发往领星官方地址，不跟随跳转', async t => {
  mockResponse(t, async req => {
    assert.equal(req.url, 'https://openapi.lingxing.com/api/auth-server/oauth/access-token');
    assert.equal(req.method, 'post');
    assert.equal(req.maxRedirects, 0);
    assert.equal(req.data.get('appId'), config.appId);
    assert.equal(req.data.get('appSecret'), config.appSecret);
    return { status: 200, data: { data: { access_token: 'mock-token' } } };
  });
  assert.equal(await getAccessToken(config), 'mock-token');
});

test('白名单错误不回显服务端消息中的私密值', async t => {
  mockResponse(t, async () => ({ status: 200, data: { code: 1001, msg: `IP 白名单 ${config.appSecret}` } }));
  await assert.rejects(getAccessToken(config), e => e.message.includes('白名单') && !e.message.includes(config.appSecret));
});

test('网络超时不输出请求内容', async t => {
  mockResponse(t, async () => { throw Object.assign(new Error(config.appSecret), { code: 'ETIMEDOUT' }); });
  await assert.rejects(getAccessToken(config), e => e.message.includes('超时') && !e.message.includes(config.appSecret));
});

test('自动按平台调用不同的订单接口，Shopify 拒绝访问时指明权限', async t => {
  const read = createOrderReader({ ...config, appId: 'mock-application' });
  mockResponse(t, async req => {
    const path = new URL(req.url).pathname;
    if (path.endsWith('/access-token')) return { status: 200, data: { data: { access_token: 'mock-token' } } };
    if (path === '/erp/sc/data/mws/orders') return { status: 200, data: { code: 0, total: 5 } };
    assert.equal(path, '/cepfPlatformOrder/open-api/newPlatformOrder/list');
    return { status: 403, data: { msg: 'permission denied: mock-token' } };
  });
  assert.equal((await read('amazon', {})).total, 5);
  await assert.rejects(read('shopify', { platformCodeList: ['10002'] }),
    e => e.message.includes('查询平台订单列表') && !e.message.includes('mock-token'));
});
