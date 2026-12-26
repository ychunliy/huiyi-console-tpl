const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const backend = path.resolve(__dirname, '..');
const worker = path.join(__dirname, 'sync-lingxing-orders.cjs');
const target = 'root@8.166.118.182';
const production = '/www/wwwroot/console-tpl/backend';
const openssh = 'C:/Windows/System32/OpenSSH';
const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'IdentitiesOnly=yes', '-i', path.join(os.homedir(), '.ssh', 'huiyi_erp_ed25519')];
const scripts = ['sync-lingxing-orders.cjs', 'lingxing-orders.service.js', 'lingxing-client.service.js'];
const safeError = /同步失败：[A-Z0-9_]+|Shopify 支付[一-龥]+|批次文件校验失败|批次日期不符|待导入记录不符合范围|分页不完整或总数变动|全部为空，停止替换|同订单号跨店冲突|同订单币种变动|另一个领星导入正在运行|导入后订单核对失败|Permission denied|Host key verification failed|Connection timed out|Connection closed/;

function run(step, executable, args) {
  const result = spawnSync(executable, args, { cwd: backend, encoding: 'utf8', timeout: 900000, windowsHide: true });
  if (result.status !== 0 || result.error) {
    const reason = (result.stderr || '').match(safeError)?.[0] || result.error?.code ||
      result.signal || `退出码 ${result.status}`;
    throw new Error(`${step}失败（${reason}）`);
  }
  return result.stdout.trim().split(/\r?\n/);
}

function ssh(step, command) {
  return run(step, `${openssh}/ssh.exe`, [...options, target, command]);
}

function report(lines, step) {
  const candidates = lines.filter(line => line.startsWith('{"range":'));
  if (candidates.length !== 1) throw new Error(`${step}缺少唯一 JSON 报告`);
  try {
    return JSON.parse(candidates[0]);
  } catch {
    throw new Error(`${step}报告格式错误`);
  }
}

function validate(result, range, expected, applied) {
  if (!['start', 'end', 'until'].every(key => result.range?.[key] === range[key]) ||
      !['amazon', 'shopify'].every(key => Number.isSafeInteger(result[key]) && result[key] > 0 &&
        (!expected || result[key] === expected[key])) ||
      (expected && (result.applied !== applied || !Number.isSafeInteger(result.old) || result.old < 0))) {
    throw new Error('订单日期、平台笔数或导入状态与预期不符');
  }
  return result;
}

function main() {
  const preflightOnly = process.argv[3] === '--preflight';
  if (process.argv[2] !== 'daily' || process.argv.length !== (preflightOnly ? 4 : 3)) {
    throw new Error('用法：sync-lingxing-production.cjs daily [--preflight]');
  }
  const { window90 } = require('../services/lingxing-orders.service');
  const range = window90();
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'lingxing-daily-'));
  const filename = `lingxing-${randomUUID()}.json`;
  const batch = path.join(local, filename);
  const stagedFiles = [filename, ...scripts, `scripts/${scripts[0]}`, `services/${scripts[1]}`,
    `services/${scripts[2]}`, 'node_modules', 'config/load-env.js', 'services/lingxing-excel.service.js'];
  let remote;
  let status = 'NOT_APPLIED';
  let failure;
  try {
    const exported = validate(report(run('导出', process.execPath, [worker, '--export', batch]), '导出'), range);
    if (!fs.statSync(batch).isFile()) throw new Error('导出未生成批次文件');
    function localImport(step, ...flags) {
      const lines = run(step, process.execPath, [worker, '--import-local', batch, ...flags]);
      return validate(report(lines, step), range, exported, flags.includes('--apply'));
    }
    const localCheck = localImport('本机预检');
    const dirs = ssh('创建暂存目录', 'umask 077 && mktemp -d /root/lingxing-preflight.XXXXXXXX')
      .filter(line => /^\/root\/lingxing-preflight\.[A-Za-z0-9]{8}$/.test(line));
    if (dirs.length !== 1) throw new Error('暂存目录格式错误');
    [remote] = dirs;
    run('上传', `${openssh}/scp.exe`, [...options, batch, worker, ...scripts.slice(1).map(name =>
      path.join(backend, 'services', name)), `${target}:${remote}/`]);

    const command = `APP_ENV=production node scripts/${scripts[0]} --import ${filename} --production`;
    const setup = ['set -e', 'umask 077', `cd ${remote}`, 'mkdir scripts services config', `chmod 600 ${filename}`,
      `mv ${scripts[0]} scripts/`, `mv ${scripts[1]} ${scripts[2]} services/`,
      `ln -s ${production}/node_modules node_modules`, `ln -s ${production}/config/load-env.js config/load-env.js`,
      `ln -s ${production}/services/lingxing-excel.service.js services/lingxing-excel.service.js`].join('; ');
    const preflight = validate(report(ssh('预检', `${setup}; ${command}`), '预检'), range, exported, false);
    if (localCheck.orderDigest !== preflight.orderDigest || !preflight.orderDigest) {
      throw new Error('两库预检的订单金额、币种或状态不一致');
    }
    if (preflightOnly) {
      status = 'PREFLIGHT_VERIFIED';
      console.log(JSON.stringify({ status, range, amazon: preflight.amazon, shopify: preflight.shopify, old: preflight.old, localOld: localCheck.old }));
    } else {
      status = 'COMMIT_UNKNOWN';
      const applied = validate(report(ssh('事务写入', `cd ${remote} && ${command} --apply`), '事务写入'), range, exported, true);
      status = 'COMMITTED_UNVERIFIED';
      const verified = validate(report(ssh('写后复核', `cd ${remote} && ${command} --verify`), '写后复核'), range, exported, false);
      if (verified.verified !== verified.old || verified.old !== exported.amazon + exported.shopify) throw new Error('写后匹配总数与批次不符');
      if (verified.orderDigest !== preflight.orderDigest) throw new Error('正式库复核与预检不符');
      status = 'PRODUCTION_VERIFIED_LOCAL_COMMIT_UNKNOWN';
      const localApplied = localImport('本机事务写入', '--apply');
      status = 'PRODUCTION_VERIFIED_LOCAL_COMMITTED_UNVERIFIED';
      const localVerified = localImport('本机写后复核', '--verify');
      if (localVerified.verified !== verified.verified || localVerified.orderDigest !== verified.orderDigest) {
        throw new Error('两库复核结果不一致');
      }
      status = 'SYNC_VERIFIED';
      console.log(JSON.stringify({ status, range, amazon: applied.amazon, shopify: applied.shopify,
        paid: verified.paid, localReplaced: localApplied.old, localVerified: localVerified.verified,
        replaced: applied.old, changedCurrency: applied.changedCurrency, verified: verified.verified, shopifyCurrencies: verified.shopifyCurrencies }));
    }
  } catch (error) {
    failure = error;
  }

  if (!status.endsWith('COMMIT_UNKNOWN')) {
    if (remote) {
      try {
        ssh('服务器暂存清理', `set -e; cd ${remote}; rm -f -- ${stagedFiles.join(' ')}; ` +
          'for dir in scripts services config; do if test -d "$dir"; then rmdir -- "$dir"; fi; done; ' +
          `cd /root; rmdir -- ${remote}`);
      } catch (error) {
        failure ||= error;
      }
    }
    try {
      fs.rmSync(batch, { force: true });
      fs.rmdirSync(local);
    } catch {
      failure ||= new Error('本机暂存清理失败');
    }
  }

  if (failure) throw new Error(`${status}：${failure.message}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
