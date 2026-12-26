importScripts('page.js');
const url = 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold';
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
async function start(mode) {
  const state = await get();
  if (state.job || (mode === 'apply' && !state.tested)) return;
  const now = Date.now();
  if (mode === 'apply') await set({ attempted: date(now) });
  if (!(await native({ mode: 'ping' })).ready) throw new Error('本机同步程序未就绪');
  await badge('…');
  const job = { start: date(now - 89 * day), end: date(now), mode, status: 'paid', phase: 'new', started: now };
  await progress(job, '正在查找已打开的 GR 旗舰店订单页…', 500);
}
async function next(job, file) {
  job[job.status] = { file, count: job.count, clickedAt: job.clickedAt };
  if (job.status === 'paid') {
    job.phase = 'new';
    job.status = 'shipped';
    return progress(job, `已付款 ${job.count} 单，准备查询已发货`, 500);
  }
  job.captured = Date.now();
  return writeBatch(job);
}
async function writeBatch(job) {
  job.phase = 'writing';
  const trial = job.mode === 'trial';
  await progress(job, trial ? '正在核对两类报表和订单号…' : '正在同步本地和线上 ERP…', 240000);
  const { mode, start, end, captured, paid, shipped, fingerprint } = job;
  const result = await native({ mode, start, end, captured, paid, shipped, fingerprint });
  if (result.error) throw new Error(result.error);
  const counts = `已付款 ${result.paid} 单，已发货 ${result.shipped} 单，实付合计 ¥${result.amount}`;
  if (trial) {
    await set({ tested: true });
    return finish(`试拉通过，尚未写入 ERP。${counts}`, true);
  }
  const describe = target => target?.ok ? `成功（移出 ${target.removed} 单）` : `未确认（${target?.reason || '缺少回执'}）`;
  const status = `本地${describe(result.local)}，线上${describe(result.online)}`;
  if (result.local?.ok && result.online?.ok) return finish(`${status}。${counts}`, true);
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
async function step(job, lastExport = 0) {
  if (!job) return;
  const now = Date.now();
  if (job.phase === 'writing') throw new Error('核对中断，请先查看 ERP 再重试');
  if (now - job.started > 3600000 || date(now) !== job.end) throw new Error('任务超时，请检查登录、确认弹窗和报表生成状态');
  if (job.phase === 'retry') return writeBatch(job);
  await later(60000);
  const label = job.status === 'paid' ? '买家已付款' : '卖家已发货';
  if (job.phase === 'new') {
    const delay = lastExport + 305000 - now;
    if (delay > 0) return progress(job, `千牛导出间隔 5 分钟，${bj(now + delay).slice(11, 19)} 继续查${label}`, delay);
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
    const forms = store.frames.filter(frame => frame.result.form);
    await set({ job, message: `已找到 GR 旗舰店，正在查${label}` });
    const frame = forms[0].frameId;
    const { count, manual, dateIssue } = await page(job.tab, job.phase, job, frame);
    if (manual) {
      if (dateIssue) job.dateIssue = dateIssue;
      job.phase = 'resume';
      job.dateRetries = (job.dateRetries || 0) + 1;
      if (job.dateRetries < 3) {
        return progress(job, `正在后台重试日期选择（${job.dateRetries}/2），${job.start} 至 ${job.end}`, 5000);
      }
      await badge('日期');
      return progress(job, `${job.dateIssue || '等待日期选择'}。请在千牛选${label}，创建时间 ${job.start} 00:00:00 至 ${job.end} 23:59:59，确认日期后助手会继续搜索`, 8000);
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
    job.exportFrame = frame;
    job.confirmed = false;
    await set({ lastExport: job.requested, job });
    await page(job.tab, 'generate', job, frame);
    return progress(job, `${label} ${count} 单，正在生成订单报表`, 2000);
  }
  if (job.phase === 'report') {
    // 千牛可能用独立标签页打开报表，Chrome 不一定提供 openerTabId。
    const hosts = chrome.runtime.getManifest().host_permissions;
    const tabs = (await chrome.tabs.query({ url: hosts })).filter(tab =>
      tab.id === job.tab || tab.openerTabId === job.tab || (job.previousTabs && !job.previousTabs.includes(tab.id)));
    const reports = [];
    let link;
    for (const tab of tabs) {
      if (tab.status !== 'complete' || !tab.url?.startsWith('https://')) continue;
      const frames = await page(tab.id, 'probe', job);
      if (frames.some(item => item.result.unopened)) continue;
      for (const { result, frameId } of frames) {
        if (result.privacy && tab.id === job.tab) {
          if (tab.id === job.tab && frameId === job.exportFrame && !job.confirmed) {
            const confirmation = await page(tab.id, 'confirmExport', job, frameId);
            if (confirmation.clicked) {
              job.confirmed = true;
              await set({ job, lastExport: Date.now() });
              return progress(job, `已确认${label}订单导出提示，等待报表生成`, 4000);
            }
          }
          await badge('确认');
          await set({ lastExport: now });
          return progress(job, '导出提示仍在显示，请检查千牛弹窗，助手会继续等待', 7000);
        }
        if (result.reports) reports.push({ tab: tab.id, frameId, related: tab.id === job.tab || tab.openerTabId === job.tab });
        if (result.link && tab.id === job.tab) link = { tab: tab.id, frameId };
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
        return progress(job, `正在下载${label}报表`, 3000);
      }
    }
    if (reports.length) {
      const report = reports.find(item => item.related) || (reports.length === 1 && reports[0]);
      if (report && now - (job.refreshed || job.requested) > 30000) {
        job.refreshed = now;
        await chrome.tabs.reload(report.tab);
      }
    } else if (link && !job.followed) {
      await page(link.tab, 'open', job, link.frameId);
      job.followed = true;
    }
    if (now - job.requested > 1200000) throw new Error('未找到对应日期和状态的新报表，请截图订单导出报表页');
    if (reports.length) return progress(job, `等待本次${label}报表，生成后自动下载（${job.start} 至 ${job.end}）`, 5000);
    return progress(job, `等待${label}报表。若页面未跳转，请在该标签页打开“查看已生成报表”`, 10000);
  }
  if (job.phase === 'download') {
    const files = (await chrome.downloads.search({ startedAfter: new Date(job.clickedAt - 1).toISOString() }))
      .filter(item => /[\\/]ExportOrderList\d+(?: \(\d+\))?\.xlsx$/i.test(item.filename));
    if (files.length > 1) throw new Error('同时下载了多份订单表，请重试');
    if (files[0]?.state === 'complete') {
      await set({ lastExport: now });
      delete job.followed;
      delete job.refreshed;
      return next(job, files[0].filename);
    }
    if (now - job.clickedAt > 180000 || files[0]?.state === 'interrupted') throw new Error('未收到完整 Excel，请检查 Chrome 下载记录');
    return later(5000);
  }
}
let queue = Promise.resolve();
function run(task) {
  queue = queue.then(task).catch(error => finish(/native|host/i.test(error.message) ? '未连接本机同步程序，请运行 install.ps1' :
    /access|permission|tab|frame/i.test(error.message) ? '请检查千牛登录状态和扩展网站权限，之后重新试拉' : error.message));
}
async function wake() {
  await schedule();
  const state = await get();
  if (state.job) return later(1000);
  const now = Date.now();
  if (state.daily && state.attempted !== date(now) && bj(now).slice(11,16) >= '08:25') await start('apply');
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
    if ((await get()).tested) await set({ daily: Boolean(enabled) });
    return schedule();
  }
  if (action === 'stop') {
    if ((await get()).job) await finish('已停止本次任务');
  } else if (['trial', 'apply'].includes(action)) await start(action);
}));
