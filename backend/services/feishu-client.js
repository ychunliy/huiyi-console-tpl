const api = 'https://open.feishu.cn/open-apis';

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

module.exports = { api, appClient, rateLimitedRequest, request };
