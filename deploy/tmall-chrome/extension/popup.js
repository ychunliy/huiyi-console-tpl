const get = id => document.getElementById(id);
async function render() {
  const { message, daily, job, tested } = await chrome.storage.local.get(null);
  get('message').textContent = message || '首次使用请先试拉。';
  get('daily').checked = Boolean(daily);
  get('daily').disabled = !tested;
  get('apply').disabled = !tested || Boolean(job);
  get('trial').disabled = Boolean(job);
  get('stop').hidden = !job;
  get('stop').disabled = job?.phase === 'writing';
}
for (const action of ['trial', 'apply', 'stop', 'daily']) {
  get(action).onclick = () => chrome.runtime.sendMessage({ action, enabled: get('daily').checked });
}
chrome.storage.onChanged.addListener(render);
render();
