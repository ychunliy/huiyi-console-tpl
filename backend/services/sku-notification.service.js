const { createHmac, randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

const api = 'https://open.feishu.cn/open-apis';
const disabled = async () => false;

// 只显示预设操作和数量，不传产品字段、操作者或请求参数。
const actions = new Map([['create', '新增'], ['update', '修改'], ['delete', '删除']]);
function skuCard(link, action, count = 1) {
  const verb = actions.get(action);
  const summary = verb && Number.isSafeInteger(count) && count > 0
    ? `${verb}了 ${count} 条产品信息，请按需查看。` : '请按需查看';
  return {
    schema: '2.0',
    header: {
      template: 'purple',
      title: { tag: 'plain_text', content: 'SKU表格已更新' }
    },
    body: {
      elements: [
        { tag: 'markdown', content: summary },
        { tag: 'hr' },
        { tag: 'markdown', content: `来自 [ERP后台-产品管理](${link})` }
      ]
    }
  };
}

// 各通道独立排队。只返回状态或数字错误码，避免日志暴露地址、凭证、收件人。
async function request(post, url, payload, token) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await post(url, {
    method: payload === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers, body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => null);
  const code = data?.code ?? data?.StatusCode;
  if (response.ok && code === 0) return { ok: true, data };
  return {
    ok: false, code,
    reason: Number.isInteger(code) ? `code ${code}` : response.ok ? '响应格式异常' : `HTTP ${response.status}`,
    retry: response.status === 429 || response.status >= 500 || [11232, 230020, 99991400].includes(code)
  };
}

// 每条消息分别重试，绝不重放整个名单。群通知和个人通知使用各自的队列。
function queuedSender(label, run, log) {
  let queue = Promise.resolve();
  return card => {
    queue = queue.then(() => run(card)).catch(() => {
      log(`[飞书 SKU] ${label}通知任务异常`);
      return false;
    });
    return queue;
  };
}

function rateLimitedRequest(interval, sleep) {
  let nextSend = 0;
  return async send => {
    let result;
    for (const delay of [0, 1500, 5000]) {
      const pause = Math.max(delay, nextSend - Date.now());
      if (pause > 0) await sleep(pause);
      nextSend = Date.now() + interval;
      try {
        result = await send();
        if (result.ok || !result.retry) break;
      } catch {
        result = { ok: false, reason: '网络超时或响应异常' };
      }
    }
    return result;
  };
}

function appClient(post, appId, appSecret, sleep) {
  const limited = rateLimitedRequest(100, sleep);
  let token;
  let refreshAt = 0;
  return (url, payload) => limited(async () => {
    if (!token || Date.now() >= refreshAt) {
      const auth = await request(post, `${api}/auth/v3/tenant_access_token/internal`, {
        app_id: appId, app_secret: appSecret
      });
      if (!auth.ok) return { ...auth, authFailed: true, reason: `应用鉴权失败：${auth.reason}` };
      token = auth.data.tenant_access_token;
      if (typeof token !== 'string' || !token) return { ok: false, authFailed: true, reason: '未取得应用凭证' };
      refreshAt = Date.now() + Math.max(0, (Number(auth.data.expire) || 0) - 120) * 1000;
    }
    const result = await request(post, url, payload, token);
    if ([99991663, 99991668].includes(result.code)) {
      token = undefined;
      result.retry = true;
    }
    return result;
  });
}

const openId = /^ou_[\w-]+$/;

// 每次变更重新获取名单；分页不完整时不按残缺名单发，也不回退到其他收件人。
async function loadMembers(call, chatId) {
  const ids = new Set();
  const pages = new Set();
  const url = new URL(`${api}/im/v1/chats/${chatId}/members?member_id_type=open_id&page_size=100&check_security_conf=true`);
  while (true) {
    const result = await call(url.href);
    if (!result.ok) return result;
    const page = result.data.data;
    if (page?.trigger_security_conf_limit) return { ok: false, reason: '群成员查询受到安全策略限制' };
    if (!Array.isArray(page?.items) || typeof page.has_more !== 'boolean') {
      return { ok: false, reason: '成员列表格式异常' };
    }
    for (const member of page.items) {
      if (member?.member_id_type === 'open_id' && openId.test(member.member_id)) ids.add(member.member_id);
    }
    if (!page.has_more) break;
    const cursor = page.page_token;
    if (typeof cursor !== 'string' || !cursor || pages.has(cursor)) return { ok: false, reason: '成员分页异常' };
    pages.add(cursor);
    url.searchParams.set('page_token', cursor);
  }
  return ids.size ? { ok: true, ids: [...ids] } : { ok: false, reason: '群中没有可用的成员 ID' };
}

// 只查群成员，不进入消息发送队列，也不向调用者返回个人信息。
async function checkSkuAudience(env, { post = fetch, sleep = wait } = {}) {
  const chatId = env.FEISHU_SKU_MEMBER_CHAT_ID?.trim();
  const appId = env.FEISHU_SKU_APP_ID?.trim();
  const secret = env.FEISHU_SKU_APP_SECRET?.trim();
  if (!appId || !secret || !/^oc_[\w-]+$/.test(chatId || '')) {
    return { ok: false, reason: '请检查应用凭证和业务群 FEISHU_SKU_MEMBER_CHAT_ID' };
  }
  const members = await loadMembers(appClient(post, appId, secret, sleep), chatId);
  if (!members.ok) return { ok: false, reason: members.reason };
  return { ok: true, count: members.ids.length };
}

function personalSender(call, chatId, recipients, log) {
  return async card => {
    const content = JSON.stringify(card);
    let ids = recipients;
    if (chatId) {
      const members = await loadMembers(call, chatId);
      if (!members.ok) {
        log(`[飞书 SKU] 获取私聊名单失败：${members.reason}`);
        return false;
      }
      ids = members.ids;
    }
    let accepted = 0;
    let firstFailure;
    for (const id of ids) {
      const type = id.includes('@') ? 'email' : 'open_id';
      const result = await call(`${api}/im/v1/messages?receive_id_type=${type}`, {
        receive_id: id, msg_type: 'interactive', content, uuid: randomUUID()
      });
      if (result.ok) accepted++;
      else firstFailure ??= result.reason;
      if (result.authFailed) break;
    }
    if (accepted !== ids.length) log(`[飞书 SKU] 私聊已接受 ${accepted}/${ids.length}，首个错误：${firstFailure}`);
    return accepted === ids.length;
  };
}

function createSkuNotifier(env, { post = fetch, sleep = wait, log = console.error, channel = 'both' } = {}) {
  // 本地及未知环境禁止群发，即使误填了正式群凭证，也只允许一个明确的收件人。
  if (env.APP_ENV !== 'production' && env.APP_ENV !== 'staging') {
    if (channel === 'group') {
      log('[飞书 SKU] 本地环境禁止向群试发');
      return disabled;
    }
    if (channel === 'both') channel = 'personal';
  }
  const webhook = env.FEISHU_SKU_WEBHOOK?.trim();
  const secret = env.FEISHU_SKU_SECRET?.trim();
  const appId = env.FEISHU_SKU_APP_ID?.trim();
  const appSecret = env.FEISHU_SKU_APP_SECRET?.trim();
  const recipient = env.FEISHU_SKU_RECIPIENT?.trim();
  const defaultHost = env.APP_ENV === 'staging' ? 'erp-test.geeksdom.com.cn' : 'www.geeksdom.com.cn';
  const target = env.FEISHU_SKU_URL?.trim() || `https://${defaultHost}/products`;
  const link = URL.canParse(target) && new URL(target);
  if (!link || link.protocol !== 'https:' || link.username || link.password || link.pathname.includes('/bot/v2/hook/')) {
    log('[飞书 SKU] 配置无效，请检查 FEISHU_SKU_URL');
    return disabled;
  }
  const cardLink = link.href.replaceAll('(', '%28').replaceAll(')', '%29');
  const senders = [];
  if ((channel === 'both' || channel === 'group') && webhook) {
    if (/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]+$/.test(webhook)) {
      const limited = rateLimitedRequest(650, sleep);
      const send = card => {
        const payload = { msg_type: 'interactive', card };
        if (secret) {
          payload.timestamp = String(Math.floor(Date.now() / 1000));
          payload.sign = createHmac('sha256', `${payload.timestamp}\n${secret}`).digest('base64');
        }
        return request(post, webhook, payload);
      };
      senders.push(queuedSender('群', async card => {
        const result = await limited(() => send(card));
        if (!result.ok) log(`[飞书 SKU] 群通知发送失败：${result.reason}`);
        return result.ok;
      }, log));
    } else {
      log('[飞书 SKU] 群通知配置无效，请检查 FEISHU_SKU_WEBHOOK');
    }
  }
  // --personal 只允许单个显式收件人；即使生产配置了整群也绝不按群试发。
  const chatId = channel === 'both' ? env.FEISHU_SKU_MEMBER_CHAT_ID?.trim() : '';
  if ((channel === 'both' || channel === 'personal') && (appId || appSecret || recipient || chatId)) {
    const recipients = [...new Set((recipient || '').split(/[,，;；]/).map(id => id.trim()).filter(Boolean))];
    const single = recipients.length === 1;
    const validList = recipients.length > 0 && recipients.every(id => openId.test(id) ||
      (single && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(id)));
    const validTarget = chatId ? /^oc_[\w-]+$/.test(chatId) : validList && (channel !== 'personal' || single);
    if (appId && appSecret && validTarget) {
      const call = appClient(post, appId, appSecret, sleep);
      senders.push(queuedSender('私聊', personalSender(call, chatId, recipients, log), log));
    } else {
      log('[飞书 SKU] 请检查应用凭证、群 ID 或私聊名单；私聊试发只允许单个指定收件人');
    }
  }
  if (!senders.length) return disabled;
  return async (action, count) => {
    const card = skuCard(cardLink, action, count);
    return (await Promise.all(senders.map(send => send(card)))).every(Boolean);
  };
}

module.exports = { checkSkuAudience, createSkuNotifier, notifySkuUpdated: createSkuNotifier(process.env) };
