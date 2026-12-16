const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const axios = require('axios');

const configFile = path.join(__dirname, '..', '.env.u9.local');
const allowedBase = 'https://www.shuoweierp.com/U9C';

function readConfig(file = configFile) {
  if (!fs.existsSync(file)) throw new Error('请先填写 backend/.env.u9.local。');
  const env = parseEnv(fs.readFileSync(file, 'utf8'));
  if (env.U9_BASE_URL?.replace(/\/$/, '') !== allowedBase)
    throw new Error('连接地址必须为已确认的硕为 U9 HTTPS 地址。');
  const config = { baseURL: allowedBase, entcode: env.U9_ENTCODE, orgcode: env.U9_ORGCODE,
    userCode: env.U9_USER_CODE, clientid: env.U9_CLIENT_ID, clientsecret: env.U9_CLIENT_SECRET };
  for (const [key, value] of Object.entries(config)) {
    if (!value?.trim() || value.includes('请填写'))
      throw new Error(key === 'clientsecret' ? '请先在本地配置文件中填写应用密钥。' : `缺少配置：${key}`);
  }
  return config;
}

function parseEnvelope(body, stage) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || body.ResCode == null)
    throw new Error(`${stage}未返回预期的 U9 JSON，可能返回了登录页或接口地址不匹配。`);
  if (String(body.ResCode) !== '0' || body.Success === false)
    throw new Error(`${stage}失败，U9 返回代码 ${String(body.ResCode).replace(/[^0-9]/g, '').slice(0, 6)}。请核对应用授权、企业/组织/用户编码及接口白名单。`);
  let data = body.Data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { /* Token may be a plain string. */ }
  }
  return data;
}

async function checkConnection(config, request = options => axios.request(options)) {
  async function call(options, stage) {
    let response;
    try {
      response = await request({ timeout: 30000, maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024, ...options });
    } catch (error) {
      // Axios errors contain request URLs, credentials and tokens; never expose them.
      const status = Number(error.response?.status);
      throw new Error(Number.isInteger(status) ? `${stage}失败，HTTP ${status}。` : `${stage}网络连接失败或超时。`);
    }
    return parseEnvelope(response.data, stage);
  }
  const data = await call({ method: 'GET', url: config.baseURL + '/webapi/OAuth2/AuthLogin',
    params: { userCode: config.userCode, entcode: config.entcode, orgcode: config.orgcode,
      clientid: config.clientid, clientsecret: config.clientsecret } }, '授权验证');
  const token = typeof data === 'string' ? data : data?.Token ?? data?.token ?? data?.access_token;
  if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token))
    throw new Error('授权接口未返回可识别的 Token；需要核对当前版本的响应格式。');
  const result = await call({ method: 'POST', url: config.baseURL + '/webapi/CommonEntity/Query',
    headers: { token, 'Content-Type': 'application/json' },
    data: { EntityFullName: 'UFIDA.U9.SM.SO.SO', PageIndex: 1, PageSize: 1,
      Orders: 'ID asc', Filters: [], ReturnFields: ['ID', 'DocNo', 'BusinessDate'] } }, '销售订单只读查询');
  if (result == null) throw new Error('查询返回为空，暂不能确认可读取订单。');
  // Only report structural evidence. Never write tokens or business records to logs.
  return { authenticated: true, queryAccepted: true, resultType: Array.isArray(result) ? 'array' : typeof result,
    ...(Array.isArray(result) ? { sampleCount: result.length } : {}) };
}

module.exports = { configFile, readConfig, parseEnvelope, checkConnection };
