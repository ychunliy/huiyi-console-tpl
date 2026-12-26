const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const axios = require('axios');
const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

function loadConfig() {
  const file = path.join(__dirname, '../.env.lingxing.local');
  const config = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : process.env;
  const appId = config.LINGXING_APP_ID?.trim();
  const appSecret = config.LINGXING_APP_SECRET?.trim();
  if (!appId || !appSecret || /[＊*]/.test(appId + appSecret)) throw new Error('请检查领星 APP ID 和 AppSecret 是否完整');
  return { appId, appSecret };
}

function apiError(status, payload, platform) {
  const text = [payload?.msg, payload?.message, payload?.error_description, payload?.error_details].join(' ');
  const code = /^-?\d{1,10}$/.test(payload?.code) ? `，业务码 ${payload.code}` : '';
  let reason = '未收到预期数据';
  if (/白名单|\bip\b|ip地址|whitelist/i.test(text)) reason = '请检查出口 IP 白名单';
  else if (/secret|密钥|appid|app_id|appkey/i.test(text)) reason = '请核对应用账号和密钥';
  else if (/权限|permission/i.test(text) || status === 403 || Number(payload?.code) === 403) {
    reason = platform === 'shopify' ? '请核对独立站（Shopify）的多平台「查询平台订单列表」权限'
      : platform === 'payments' ? '请核对多平台「查询订单管理订单列表」权限'
      : platform === 'amazon' ? '请核对亚马逊订单查询权限' : '请核对接口权限';
  }
  else if (/签名|sign/i.test(text)) reason = '签名未通过';
  else if (/限流|频繁|limit/i.test(text)) reason = '请求频率受限';
  return new Error(`领星接口异常（HTTP ${status}${code}）：${reason}`);
}

async function request(url, options) {
  try {
    const response = await axios({ url, ...options, timeout: 35000, signal: AbortSignal.timeout(36000),
      maxRedirects: 0, proxy: false, validateStatus: () => true });
    return { status: response.status, payload: response.data };
  } catch (error) {
    const code = error.cause?.code || error.code || error.name;
    if (['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].includes(code)) throw new Error('连接领星超时，请检查本机网络和出口 IP 白名单，无需重置密钥。');
    throw new Error(`无法连接领星（${/^[A-Za-z0-9_]+$/.test(code) ? code : 'network'}）`);
  }
}

async function getAccessToken({ appId, appSecret }) {
  const body = new FormData();
  body.set('appId', appId);
  body.set('appSecret', appSecret);
  const { status, payload } = await request('https://openapi.lingxing.com/api/auth-server/oauth/access-token', { method: 'POST', data: body });
  const token = payload?.data?.access_token;
  if (status !== 200 || typeof token !== 'string' || !token) throw apiError(status, payload);
  return token;
}


const endpoints = {
  amazon: '/erp/sc/data/mws/orders',
  payments: '/pb/mp/order/v2/list',
  shopify: '/cepfPlatformOrder/open-api/newPlatformOrder/list',
};

// 领星要求把业务参数与公共参数一起按键排序，数组按 JSON 参与签名。
function signedParams(appId, token, body) {
  const query = { app_key: appId, access_token: token, timestamp: Math.floor(Date.now() / 1000) };
  const params = { ...body, ...query };
  const content = Object.keys(params).sort().map(key => {
    const value = params[key];
    return `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`;
  }).join('&');
  const digest = crypto.createHash('md5').update(content).digest('hex').toUpperCase();
  const key = Buffer.from(appId);
  const cipher = crypto.createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  query.sign = Buffer.concat([cipher.update(digest), cipher.final()]).toString('base64');
  return new URLSearchParams(query);
}

function createOrderReader(config) {
  let token, refreshAt = 0, nextRequest = 0;
  return async (platform, body) => {
    if (!Object.hasOwn(endpoints, platform)) throw new Error('不支持的领星订单平台');
    if (Date.now() < nextRequest) await delay(nextRequest - Date.now());
    if (Date.now() >= refreshAt) {
      token = await getAccessToken(config);
      refreshAt = Date.now() + 4 * 60_000;
    }
    const url = 'https://openapi.lingxing.com' + endpoints[platform];
    const params = signedParams(config.appId, token, body);
    nextRequest = Date.now() + 1200;
    const { status, payload } = await request(url, { method: 'POST', params, data: body });
    if (status !== 200 || String(payload?.code) !== '0') throw apiError(status, payload, platform);
    return payload;
  };
}

module.exports = { loadConfig, getAccessToken, createOrderReader };
