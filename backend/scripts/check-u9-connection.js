// Read-only probe: no DB imports, DELETE, INSERT, schema changes or scheduled replacement.
const { readConfig, checkConnection } = require('../config/u9-connection');

async function main() {
  if (process.argv.includes('--validate-config')) {
    readConfig();
    console.log('本地配置完整；此检查没有联网。');
    return;
  }
  const result = await checkConnection(readConfig());
  console.log('U9 授权成功，销售订单查询接口已接受只读请求。');
  console.log(JSON.stringify(result));
  console.log('仅检查一页一条订单的查询权限；尚未验证42个字段和自动同步。现有订单未修改。');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
