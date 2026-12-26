const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');
const { join } = require('node:path');
const { createHmac } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const axios = require('axios');

function loadConfig() {
  const config = parseEnv(readFileSync(join(__dirname, '../.env.1688.local'), 'utf8'));
  const { ALIBABA1688_APP_KEY: key, ALIBABA1688_APP_SECRET: secret, ALIBABA1688_ACCESS_TOKEN: token } = config;
  if (!/^\d+$/.test(key || '') || !secret || !token || /[\s＊*]/.test(secret + token)) throw new Error('请检查 1688 本地授权配置');
  return { key, secret, token };
}

function errorReason(status, payload) {
  const text = [payload?.error_code, payload?.error_message, payload?.exception, payload?.errorCode, payload?.errorMsg, payload?.message, payload?.errorMessage, payload?.error_description].join(' ');
  let reason = '未收到有效订单列表';
  if (/签名|signature/i.test(text)) reason = '签名未通过，请核对应用配置';
  else if (/令牌|token|授权失效/i.test(text)) reason = '请核对主账号授权状态和令牌';
  else if (/权限|permission|unauthorized|无权/i.test(text)) reason = '请检查卖家订单列表查询权限';
  else if (/频率|限流|quota|throttl/i.test(text)) reason = '请求频率或当日额度受限';
  else if (/参数|argument|param/i.test(text)) reason = '订单查询参数不符合要求';
  else if (/不存在|not found|not exist/i.test(text)) reason = '接口不可用';
  return new Error(`1688 请求失败（HTTP ${status}）：${reason}`);
}

// 只开放卖家订单列表接口。令牌随表单提交，禁止跳转和回显请求内容。
function createReader({ key, secret, token }) {
  const path = `param2/1/com.alibaba.trade/alibaba.trade.getSellerOrderList/${key}`;
  let next = 0;
  return async ({ createStartTime, createEndTime, page, pageSize, orderStatus }) => {
    if (Date.now() < next) await delay(next - Date.now());
    const args = { access_token: token, createStartTime, createEndTime, page, pageSize };
    if (orderStatus) args.orderStatus = orderStatus;
    const message = path + Object.keys(args).sort().map(k => k + args[k]).join('');
    args._aop_signature = createHmac('sha1', secret).update(message).digest('hex').toUpperCase();
    next = Date.now() + 650;
    let response;
    try {
      response = await axios.post(`https://gw.open.1688.com/openapi/${path}`, new URLSearchParams(args).toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        timeout: 30000, signal: AbortSignal.timeout(35000), proxy: false, maxRedirects: 0,
        responseType: 'text', transformResponse: [data => data], validateStatus: () => true,
      });
    } catch { throw new Error('连接 1688 失败，请检查网络'); }
    let payload;
    try {
      // 订单号超过 JS 安全整数范围，必须保留响应的原始数字串。
      payload = JSON.parse(response.data, (k, v, ctx) => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) ? ctx.source : v);
    } catch { throw new Error(`1688 未返回有效 JSON（HTTP ${response.status}）`); }
    if (response.status !== 200 || !Array.isArray(payload?.result) || payload.success !== true) throw errorReason(response.status, payload);
    return payload;
  };
}

module.exports = { loadConfig, createReader };
