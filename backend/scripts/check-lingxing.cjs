const { loadConfig, getAccessToken } = require('../services/lingxing-client.service');

async function main() {
  const config = loadConfig();
  await getAccessToken(config);
  console.log('领星授权成功，已获取访问令牌（仅保存在内存）。');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
