// Read-only, bounded field/filter diagnostics. Local record samples are ignored
// by Git; stdout contains structural information, not record values.
const fs = require('node:fs');
const path = require('node:path');
const { createU9Client } = require('../services/u9-client.service');

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('需要本地探测配置文件');
  const probes = JSON.parse(fs.readFileSync(file, 'utf8'));
  const client = createU9Client();
  const dir = path.resolve(__dirname, '../u9-diagnostics.local');
  fs.mkdirSync(dir, { recursive: true });
  function shape(value, depth = 0) {
    if (depth > 6) return typeof value;
    if (Array.isArray(value)) return { count: value.length, item: value.length ? shape(value[0], depth + 1) : null };
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v, depth + 1)]));
    return value === null ? 'null' : typeof value;
  }
  for (const probe of probes) {
    if (!/^[a-z0-9-]+$/i.test(probe.name)) throw new Error('探测文件名无效');
    try {
      const rows = await client.query({ fields: probe.fields, filters: probe.filters || [],
        pageSize: probe.pageSize || 1, page: probe.page || 1, orders: probe.orders || 'ID desc', entity: probe.entity });
      fs.writeFileSync(path.join(dir, probe.name + '.json'), JSON.stringify(rows, null, 2));
      console.log(JSON.stringify({ name: probe.name, structure: shape(rows) }));
    } catch (error) { console.log(JSON.stringify({ name: probe.name, error: error.message })); }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
