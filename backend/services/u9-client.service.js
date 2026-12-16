const axios = require('axios');
const { readConfig, parseEnvelope } = require('../config/u9-connection');

// Each run obtains a fresh token. Never persist authorization responses or
// surface Axios errors: they can include credentials in the request URL.
function createU9Client(config = readConfig(), request = options => axios.request(options)) {
  let token;
  async function call(options, stage) {
    let response;
    try {
      response = await request({ timeout: 60000, maxRedirects: 0,
        maxContentLength: 32 * 1024 * 1024, ...options });
    } catch (error) {
      const status = Number(error.response?.status);
      throw new Error(Number.isInteger(status) ? `${stage}失败，HTTP ${status}。` : `${stage}网络连接失败或超时。`);
    }
    return parseEnvelope(response.data, stage);
  }
  async function login() {
    const data = await call({ method: 'GET', url: config.baseURL + '/webapi/OAuth2/AuthLogin',
      params: { userCode: config.userCode, entcode: config.entcode, orgcode: config.orgcode,
        clientid: config.clientid, clientsecret: config.clientsecret } }, '授权验证');
    token = typeof data === 'string' ? data : data?.Token ?? data?.token ?? data?.access_token;
    if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new Error('U9授权未返回有效Token。');
  }
  async function query({ fields, filters = [], page = 1, pageSize = 100, orders = 'ID asc',
    entity = 'UFIDA.U9.SM.SO.SO' }) {
    if (!token) await login();
    const rows = await call({ method: 'POST', url: config.baseURL + '/webapi/CommonEntity/Query',
      headers: { token, 'Content-Type': 'application/json' },
      data: { EntityFullName: entity, PageIndex: page, PageSize: pageSize,
        Orders: orders, Filters: filters, ReturnFields: fields } }, '销售订单查询');
    if (!Array.isArray(rows)) throw new Error('销售订单查询返回的不是完整记录数组。');
    return rows;
  }
  return { query, organization: config.orgcode };
}
module.exports = { createU9Client };
