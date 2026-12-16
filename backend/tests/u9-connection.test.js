const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkConnection, parseEnvelope } = require('../config/u9-connection');
const config = { baseURL: 'https://www.shuoweierp.com/U9C', entcode: '004', orgcode: '110',
  userCode: 'HYYG021', clientid: 'B2B_ORDER_SYNC', clientsecret: 'private-key' };

test('授权后只发一条销售订单只读请求，不返回 Token 或业务数据', async () => {
  const calls = [];
  const result = await checkConnection(config, async options => {
    calls.push(options);
    return { data: { ResCode: 0, Success: true,
      Data: calls.length === 1 ? JSON.stringify({ Token: 'private-token' }) : [{ ID: 'private-order' }] } };
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params.entcode, '004');
  assert.equal(calls[0].maxRedirects, 0);
  assert.equal(calls[1].headers.token, 'private-token');
  assert.equal(calls[1].url, config.baseURL + '/webapi/CommonEntity/Query');
  assert.equal(calls[1].data.PageSize, 1);
  assert.equal(result.sampleCount, 1);
  assert.ok(!JSON.stringify(result).includes('private-'));
});

test('网络异常和 U9 业务错误不泄露密钥、Token、请求地址或返回消息', async () => {
  await assert.rejects(checkConnection(config, async () => {
    throw new Error('private-key private-token ?clientsecret=private-key');
  }), { message: '授权验证网络连接失败或超时。' });
  assert.throws(() => parseEnvelope({ ResCode: 401, ResMsg: 'private-key' }, '授权验证'), error =>
    error.message.includes('401') && !error.message.includes('private-key'));
});

test('登录页、空 Token 和业务失败都中止，不继续读取订单', async () => {
  assert.throws(() => parseEnvelope('<html>login</html>', '授权验证'), /预期的 U9 JSON/);
  let calls = 0;
  await assert.rejects(checkConnection(config, async () => {
    calls++;
    return { data: { ResCode: 0, Data: {} } };
  }), /未返回可识别的 Token/);
  assert.equal(calls, 1);
  assert.throws(() => parseEnvelope({ ResCode: 0, Success: false }, '查询'), /失败/);
});
