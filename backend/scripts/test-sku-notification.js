// 只能明确指定一个试发目标，不连接数据库，也不会新增或修改产品。
require('../config/load-env');
const { checkSkuAudience, createSkuNotifier } = require('../services/sku-notification.service');

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-members') {
    const result = await checkSkuAudience(process.env);
    if (result.ok) console.log(`群成员名单去重后共 ${result.count} 人。未发送消息，尚未验证每人的接收权限。`);
    else {
      console.error(`核对成员失败：${result.reason}。未发送消息。`);
      process.exitCode = 1;
    }
    return;
  }
  const target = args.find(arg => arg === '--personal' || arg === '--group');
  if (args.length !== 2 || !args.includes('--send') || !target) {
    console.log('未发送。只核对人数：--check-members；仅试发私聊：--personal --send；仅试发群：--group --send。');
    if (args.length) process.exitCode = 1;
    return;
  }
  const channel = target.slice(2);
  const label = channel === 'personal' ? '私聊' : '群';
  const notify = createSkuNotifier(process.env, { channel });
  if (await notify()) {
    console.log(`飞书已接受${label}卡片，请核对消息和「ERP后台-产品管理」链接。`);
  } else {
    console.error(`${label}未确认发送成功，请检查该通道的配置和日志。`);
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error('飞书试发失败，请检查后端配置和网络。');
  process.exitCode = 1;
});
