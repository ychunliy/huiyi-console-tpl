// Read-only diagnostics. Credentials, tokens and record values never go to stdout.
const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const { readConfig, parseEnvelope } = require('../config/u9-connection');

async function main() {
  const config = readConfig();
  let token;
  async function call(options, stage) {
    let response;
    try { response = await axios.request({ timeout: 30000, maxRedirects: 0,
      maxContentLength: 8 * 1024 * 1024, ...options }); }
    catch (error) { throw new Error(`${stage}: HTTP ${Number(error.response?.status) || 'network'}`); }
    return parseEnvelope(response.data, stage);
  }
  const auth = await call({ method: 'GET', url: config.baseURL + '/webapi/OAuth2/AuthLogin',
    params: { userCode: config.userCode, entcode: config.entcode, orgcode: config.orgcode,
      clientid: config.clientid, clientsecret: config.clientsecret } }, 'Auth');
  token = typeof auth === 'string' ? auth : auth?.Token ?? auth?.token ?? auth?.access_token;
  if (typeof token !== 'string' || !token.trim()) throw new Error('Missing token');
  const fields = process.argv.slice(2);
  const result = await call({ method: 'POST', url: config.baseURL + '/webapi/CommonEntity/Query',
    headers: { token, 'Content-Type': 'application/json' },
    data: { EntityFullName: 'UFIDA.U9.SM.SO.SO', PageIndex: 1, PageSize: 1,
      Orders: 'ID desc', Filters: [], ReturnFields: fields } }, 'Query');
  const dir = path.resolve(__dirname, '../u9-diagnostics.local');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sample.json'), JSON.stringify(result, null, 2));
  function structure(value, depth = 0) {
    if (depth > 4) return typeof value;
    if (Array.isArray(value)) return { count: value.length, item: structure(value[0], depth + 1) };
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, structure(v, depth + 1)]));
    return value === null ? 'null' : typeof value;
  }
  console.log(JSON.stringify({ saved: 'backend/u9-diagnostics.local/sample.json', structure: structure(result) }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
