importScripts('page.js');
const url = 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold';
const reportUrl = 'https://myseller.taobao.com/home.htm/trade-platform/tp/export-list';
const native = request => chrome.runtime.sendNativeMessage('cn.geeksdom.tmall', request);
const day = 86400000;
const bj = time => new Date(time + 28800000).toISOString();
const date = time => bj(time).slice(0, 10);
const set = values => chrome.storage.local.set(values);
const get = () => chrome.storage.local.get(null);
const badge = text => chrome.action.setBadgeText({ text });
const later = (ms = 10000) => chrome.alarms.create('step', { when: Date.now() + ms });
async function schedule() {
  const now = Date.now();
  const today = Date.parse(date(now) + 'T08:25:00+08:00');
  await chrome.alarms.create('daily', { when: today > now ? today : today + day });
}
async function page(tabId, action, job, frameId) {
  const target = frameId == null ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] };
  const frames = await chrome.scripting.executeScript({ target, func: sellerPage, args: [action, job] });
  if (action === 'probe') return frames.filter(frame => frame.result);
  const result = frames[0]?.result;
  if (!result || result.error) throw new Error(result?.error || '千牛页面已跳转，请重试');
  return result;
}
async function finish(message, success = false) {
  await chrome.alarms.clear('step');
  await set({ job: null, message: `${bj(Date.now()).slice(0, 16).replace('T', ' ')} · ${message}` });
  await badge(success ? 'OK' : '!');
}
async function progress(job, message, delay) {
  await set({ job, message });
  await later(delay);
}
async function start(mode, scheduled = false) {
  const state = await get();
  if (state.job || (mode === 'apply' && !state.tested)) return;
  const now = Date.now();
  const job = { start: date(now - 89 * day), end: date(now), mode, scheduled, status: 'shipped', phase: 'new', started: now };
  if (scheduled) await set({ attempted: job.end, job });
  await begin(job);
}
async function begin(job) {
  if (!(await native({ mode: 'ping' })).ready) throw new Error('本机同步程序未就绪');
  await badge('…');
  await progress(job, '正在查找已打开的 GR 旗舰店订单页…', 500);
}
async function failed(error) {
  const reason = /native|host/i.test(error.message) ? '未连接本机同步程序，请运行 install.ps1' :
    /access|permission|tab|frame/i.test(error.message) ? '请检查千牛登录状态和扩展网站权限' : error.message;
  const { job, daily } = await get();
  const now = Date.now();
  if (!daily || !job?.scheduled || job.end !== date(now)) return finish(reason);
  const failures = (job.failures || 0) + 1;
  const delay = [5, 15, 30, 60][Math.min(failures, 4) - 1] * 60000;
  const retryAt = now + delay;
  if (date(retryAt) !== job.end) return finish(`${reason}。明早 08:25 再同步`);
  const retry = { scheduled: true, mode: 'apply', phase: 'dailyRetry', start: job.start, end: job.end, failures, retryAt };
  // 留出查询和生成第二份报表的时间，本机只接受一小时内的文件。
  const shippedAt = job.shipped?.clickedAt ?? job.started;
  if (job.shipped && !job.paid && retryAt - shippedAt < 35 * 60000) {
    retry.shipped = job.shipped;
    retry.started = job.started;
    retry.tab = job.tab;
    retry.reportTab = job.reportTab;
  }
  const resume = retry.shipped ? '保留已发货结果，重试已付款' : '重新查询已发货';
  await progress(retry, `定时同步失败：${reason}。${bj(retryAt).slice(11, 19)} ${resume}`, delay);
}
async function returnToOrders(job, orderId) {
  if (job.reportTab == null || orderId == null || job.reportTab === orderId) return;
  const report = await chrome.tabs.get(job.reportTab).catch(() => null);
  if (!report?.active || !report.url?.startsWith(reportUrl)) return;
  const order = await chrome.tabs.get(orderId).catch(() => null);
  if (order && order.windowId === report.windowId && order.url?.startsWith(url)) {
    await chrome.tabs.update(orderId, { active: true }).catch(() => null);
  }
}
async function next(job, file) {
  job[job.status] = { file, count: job.count, clickedAt: job.clickedAt };
  if (!job.shipped || !job.paid) {
    job.phase = 'new';
    job.status = job.shipped ? 'paid' : 'shipped';
    const remaining = job.shipped ? '已付款' : '已发货';
    delete job.clickedAt;
    await set({ job, ...(file ? { lastExport: Date.now() } : {}), message: `第一步完成，共 ${job.count} 单，准备查询${remaining}（2/2）` });
    await later(500);
    if (file) await returnToOrders(job, job.tab);
    return;
  }
  job.captured = Date.now();
  if (file) await set({ lastExport: job.captured });
  return writeBatch(job);
}
async function writeBatch(job) {
  job.phase = 'writing';
  const trial = job.mode === 'trial';
  await progress(job, trial ? '正在核对两类报表和订单号…' : '正在同步本地和线上 ERP…', 240000);
  const { mode, start, end, captured, paid, shipped, fingerprint } = job;
  const result = await native({ mode, start, end, captured, paid, shipped, fingerprint });
  if (result.error) throw new Error(result.error);
  const counts = `已发货 ${result.shipped} 单，已付款 ${result.paid} 单，实付合计 ¥${result.amount}`;
  if (trial) {
    await set({ tested: true });
    return finish(`试拉通过，尚未写入 ERP。${counts}`, true);
  }
  const describe = target => target?.ok ? `成功（移出 ${target.removed} 单）` : `未确认（${target?.reason || '缺少回执'}）`;
  const status = `本地${describe(result.local)}，线上${describe(result.online)}`;
  if (result.local?.ok && result.online?.ok) {
    if (bj(Date.now()).slice(11,16) >= '08:25') await set({ attempted: job.end });
    return finish(`${status}。${counts}`, true);
  }
  if (!result.fingerprint || job.retried) throw new Error(`${status}。请检查后重新同步`);
  job.fingerprint = result.fingerprint;
  job.retried = true;
  job.phase = 'retry';
  return progress(job, `${status}。1 分钟后用同批订单重试`, 60000);
}
function verifiedShop(frames) {
  return frames.some(frame => frame.result.shop) && !frames.some(frame => frame.result.unopened);
}
async function findStore(job) {
  const tabs = await chrome.tabs.query({ url: chrome.runtime.getManifest().host_permissions });
  const priority = tab => tab.id === job.tab ? 3 : Number(tab.active) + Number(tab.url?.startsWith(url));
  tabs.sort((a, b) => priority(b) - priority(a));
  let unopened = false;
  for (const tab of tabs) {
    if (tab.status !== 'complete' || tab.discarded) continue;
    let frames;
    try {
      frames = await page(tab.id, 'probe', job);
    } catch {
      continue; // A tab may have navigated while the list was being inspected.
    }
    unopened ||= frames.some(frame => frame.result.unopened);
    if (!verifiedShop(frames)) continue;
    const forms = frames.filter(frame => frame.result.form);
    if (forms.length === 1 && !frames.some(frame => frame.result.privacy || frame.result.link || frame.result.reports)) {
      return { tab, frames };
    }
  }
  return { unopened };
}
async function confirmNotice(job, tab, frames) {
  const prompts = frames.filter(frame => frame.result.navigation);
  if (job.phase === 'report' && tab === job.tab && prompts.length) {
    if (job.navigationAttempts >= 2 || prompts.length !== 1) {
      job.navigationAttempts = 2;
      return false; // 继续核对已生成的报表，避免重复申请。
    }
    const result = await page(tab, 'confirmNavigation', job, prompts[0].frameId);
    job.navigationAttempts = (job.navigationAttempts || 0) + 1;
    if (result.clicked) {
      job.openAttempts = (job.openAttempts || 0) + 1;
      job.lastOpen = Date.now();
    }
    await progress(job, result.clicked ? '已点击“确定”，正在查找订单报表页' : '正在核对千牛报表跳转弹窗', 3000);
    return true;
  }
  const notices = frames.filter(frame => frame.result.privacy);
  if (!notices.length) return false;
  if (notices.length > 1) throw new Error('检测到多个订单导出提示，无法确定本次提示');
  if (job.noticeAttempts >= 3) throw new Error('千牛订单提示仍未关闭，自动确认已重试三次');
  const result = await page(tab, 'confirmExport', job, notices[0].frameId);
  job.noticeAttempts = (job.noticeAttempts || 0) + 1;
  const message = result.clicked ? '已自动确认订单提示，正在等待千牛处理' : result.reason || '正在重新核对订单导出提示';
  if (result.clicked && job.phase === 'report') await set({ lastExport: Date.now() });
  await progress(job, message, 5000);
  return true;
}
async function step(job, lastExport = 0) {
  if (!job) return;
  const now = Date.now();
  if (job.phase === 'dailyRetry') {
    if (!(await get()).daily || job.end !== date(now)) return finish('上次补跑已结束');
    if (now < job.retryAt) return later(job.retryAt - now);
    delete job.paid; // 旧版补跑可能保留了先查的已付款报表。
    if (job.shipped && now - (job.shipped.clickedAt ?? job.started) >= 35 * 60000) delete job.shipped;
    return begin({ ...job, phase: 'new', status: job.shipped ? 'paid' : 'shipped', started: now });
  }
  if (job.phase === 'writing') throw new Error('核对中断，请先查看 ERP 再重试');
  if (now - job.started > 3600000 || date(now) !== job.end) throw new Error('任务超时，请检查登录、确认弹窗和报表生成状态');
  if (job.phase === 'retry') return writeBatch(job);
  await later(60000);
  if (job.phase === 'new' && !job.shipped && !job.paid) job.status = 'shipped';
  const label = job.status === 'paid' ? '买家已付款' : '卖家已发货';
  if (job.phase === 'new') {
    const delay = lastExport + 305000 - now;
    const stage = job.shipped || job.paid ? '第二步（2/2）' : '第一步（1/2）';
    if (delay > 0) return progress(job, `${stage}，${bj(now + delay).slice(11, 19)} 查询${label}`, delay);
    job.opened = now;
    job.phase = 'search';
    job.triedEntry = false;
    job.dateRetries = 0;
    job.reused = true;
  }
  if (job.phase === 'search' || job.phase === 'resume') {
    const store = await findStore(job);
    if (!store.tab) {
      if (!store.unopened && !job.triedEntry && job.phase === 'search') {
        const tab = await chrome.tabs.create({ url, active: false });
        job.tab = tab.id;
        job.triedEntry = true;
        job.reused = false;
        return progress(job, `等待 GR 旗舰店订单页，准备查${label}`, 5000);
      }
      const reason = store.unopened ? '已跳过“未开店”页面' : '未找到 GR 旗舰店订单页';
      if (now - job.opened > 120000) throw new Error(`${reason}，请打开 GR 旗舰店的“已卖出宝贝”后重试`);
      return progress(job, `${reason}。请在此浏览器打开 GR 旗舰店的“已卖出宝贝”，助手会自动继续`, 5000);
    }
    if (store.tab.id !== job.tab) {
      job.phase = 'search';
      job.reused = true;
    }
    job.tab = store.tab.id;
    if (job.shipped && !store.tab.active) await returnToOrders(job, job.tab);
    const forms = store.frames.filter(frame => frame.result.form);
    await set({ job, message: `GR 旗舰店（${job.shipped || job.paid ? 2 : 1}/2）正在查${label}` });
    const frame = forms[0].frameId;
    const { count, manual, dateIssue } = await page(job.tab, job.phase, job, frame);
    if (manual) {
      if (dateIssue) job.dateIssue = dateIssue;
      job.phase = 'resume';
      job.dateRetries = (job.dateRetries || 0) + 1;
      const reason = job.dateIssue || '日期范围尚未生效';
      if (job.dateRetries >= 6) throw new Error(`${reason}，自动确认日期失败，已停止本次同步`);
      return progress(job, `${reason}，正在自动重试（${job.dateRetries}/5）`, job.dateRetries * 5000);
    }
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('无法确认订单数');
    delete job.dateIssue;
    job.count = count;
    const current = await page(job.tab, 'probe', job);
    if (!verifiedShop(current) || !current.some(item => item.frameId === frame && item.result.form)) {
      throw new Error('查询期间店铺或订单页发生变化，请回到 GR 旗舰店重试');
    }
    if (!count) return next(job);
    job.previousTabs = (await chrome.tabs.query({ url: chrome.runtime.getManifest().host_permissions })).map(tab => tab.id);
    job.requested = Date.now();
    job.phase = 'report';
    job.noticeAttempts = 0;
    job.openAttempts = 0;
    job.navigationAttempts = 0;
    job.directReportOpened = false;
    await set({ lastExport: job.requested, job });
    await page(job.tab, 'generate', job, frame);
    // 在生成报表后立即探测弹窗，页面跳转或弹窗延迟时由下一轮继续。
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 400));
      const frames = await page(job.tab, 'probe', job).catch(() => []);
      if (!frames.length) break;
      if (await confirmNotice(job, job.tab, frames)) return;
      if (frames.some(item => item.result.link || item.result.reports)) break;
    }
    return progress(job, `${label} ${count} 单，正在生成订单报表`, 2000);
  }
  if (job.phase === 'report') {
    if (now - job.requested > 1200000) throw new Error('未找到本次申请且日期和订单状态匹配的报表');
    const hosts = chrome.runtime.getManifest().host_permissions;
    const tabs = await chrome.tabs.query({ url: hosts });
    const reports = [];
    let link;
    for (const tab of tabs) {
      if (tab.status !== 'complete' || tab.discarded || !tab.url?.startsWith('https://')) continue;
      const source = tab.id === job.tab;
      const related = source || tab.id === job.reportTab || tab.openerTabId === job.tab || !job.previousTabs?.includes(tab.id);
      if (!related && !job.openAttempts) continue;
      let frames;
      try {
        frames = await page(tab.id, 'probe', job);
      } catch {
        continue; // 标签页可能正在切换到报表页。
      }
      if (frames.some(item => item.result.unopened)) continue;
      if (source && await confirmNotice(job, tab.id, frames)) return;
      for (const { result, frameId } of frames) {
        if (result.reports) reports.push({ tab: tab.id, frameId, related });
        if (result.link && source) link = { tab: tab.id, frameId };
      }
    }
    const ready = [];
    for (const report of reports) {
      const match = await page(report.tab, 'matchReport', job, report.frameId);
      if (match.ready) ready.push(report);
    }
    if (ready.length > 1) throw new Error('多个页面都显示了本次报表，请关闭重复页面后重试');
    if (ready.length) {
      const report = ready[0];
      job.clickedAt = Date.now();
      const result = await page(report.tab, 'download', job, report.frameId);
      if (result.clicked) {
        job.phase = 'download';
        job.reportTab = report.tab;
        job.noticeAttempts = 0;
        return progress(job, `正在下载${label}报表`, 3000);
      }
    }
    const report = reports.find(item => item.tab === job.reportTab) || reports.find(item => item.related);
    if (job.navigationAttempts >= 2 && !job.directReportOpened) {
      job.directReportOpened = true;
      job.refreshed = now;
      if (report) {
        await chrome.tabs.reload(report.tab);
      } else {
        const tab = await chrome.tabs.create({ url: reportUrl, active: false });
        job.reportTab = tab.id;
      }
      return progress(job, '正在直接核对千牛报表页的本次订单', 5000);
    }
    if (report && now - (job.refreshed || job.requested) > 30000) {
      job.refreshed = now;
      await chrome.tabs.reload(report.tab);
    } else if (!report && !job.directReportOpened && link && (job.openAttempts || 0) < 3 && now - (job.lastOpen || 0) > 20000) {
      const result = await page(link.tab, 'open', job, link.frameId);
      if (result.opened) {
        job.lastOpen = now;
        job.openAttempts = (job.openAttempts || 0) + 1;
      }
    }
    return progress(job, `等待本次${label}报表，核对后自动下载（${job.start} 至 ${job.end}）`, 5000);
  }
  if (job.phase === 'download') {
    const files = (await chrome.downloads.search({ startedAfter: new Date(job.clickedAt - 1).toISOString() }))
      .filter(item => /[\\/]ExportOrderList\d+(?: \(\d+\))?\.xlsx$/i.test(item.filename));
    if (files.length > 1) throw new Error('同时下载了多份订单表，请重试');
    if (files[0]?.state === 'complete') {
      delete job.lastOpen;
      delete job.refreshed;
      return next(job, files[0].filename);
    }
    if (now - job.clickedAt > 180000 || files[0]?.state === 'interrupted') throw new Error('未收到完整 Excel，请检查 Chrome 下载记录');
    if (!files.length && job.reportTab != null) {
      const frames = await page(job.reportTab, 'probe', job);
      if (await confirmNotice(job, job.reportTab, frames)) return;
    }
    return later(5000);
  }
}
let queue = Promise.resolve();
function run(task) {
  queue = queue.then(task).catch(failed);
}
async function wake() {
  await schedule();
  const state = await get();
  const now = Date.now();
  if (state.job && state.job.end === date(now)) {
    if (state.daily && state.attempted !== date(now) && bj(now).slice(11,16) >= '08:25') {
      await chrome.alarms.create('daily', { when: now + 60000 });
    }
    return later(1000);
  }
  if (state.job) await finish('前一天任务已过期');
  if (state.daily && state.attempted !== date(now) && bj(now).slice(11,16) >= '08:25') await start('apply', true);
}
chrome.runtime.onStartup.addListener(() => run(wake));
chrome.runtime.onInstalled.addListener(() => run(wake));
chrome.alarms.onAlarm.addListener(alarm => run(async () => {
  if (alarm.name === 'daily') return wake();
  const state = await get();
  await step(state.job, state.lastExport);
}));
chrome.runtime.onMessage.addListener(({ action, enabled }) => run(async () => {
  if (action === 'daily') {
    const state = await get();
    if (state.tested) await set({ daily: Boolean(enabled) });
    if (!enabled && state.job?.phase === 'dailyRetry') await finish('已取消自动补跑');
    return schedule();
  }
  if (action === 'stop') {
    if ((await get()).job) await finish('已停止本次任务');
  } else if (['trial', 'apply'].includes(action)) await start(action);
}));
