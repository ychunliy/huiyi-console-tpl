// Compare downloaded source fields to existing Excel without altering either.
// Suggestions are evidence for review, never an automatically approved mapping.
const fs = require('node:fs');
const path = require('node:path');
const { COLUMNS, parseB2bWorkbook, excelDate } = require('../services/b2b-excel.service');

function flatten(value, prefix, out = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? prefix + '.' + key : key, out);
  } else if (!Array.isArray(value)) out[prefix] = value;
  return out;
}
function normalize(value, column) {
  if (value === null || value === undefined || value === '') return null;
  if (column.numeric) return Number(value);
  if (column.key === 'biz_date') return excelDate(value);
  if (column.key === 'created_time') return excelDate(value, true);
  return String(value);
}
function audit(snapshotFile, excelFile) {
  const orders = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  const previous = parseB2bWorkbook(excelFile);
  const rows = new Map();
  for (const order of orders) for (const line of order.SOLines) {
    rows.set(JSON.stringify([order.DocNo, String(line.DocLineNo)]),
      { ...flatten(order, 'order'), ...flatten(line, 'line') });
  }
  const samples = [], absent = [];
  for (const order of previous) for (const line of order.items) {
    const source = rows.get(JSON.stringify([order.order_no, String(line.line_no)]));
    if (!source) { absent.push([order.order_no, line.line_no]); continue; }
    samples.push({ values: JSON.parse(line.raw_data).values, source });
  }
  const candidates = new Set(samples.flatMap(row => Object.keys(row.source)));
  const report = { generatedAt: new Date().toISOString(), mode: 'read-only', sourceOrders: orders.length,
    sourceLines: rows.size, baselineOrders: previous.length, baselineLines: previous.flatMap(o => o.items).length,
    matchedLines: samples.length, baselineLinesAbsent: absent, mappingApproved: false,
    columns: COLUMNS.map((column, index) => {
      const nonblank = samples.filter(row => normalize(row.values[index], column) !== null);
      const informative = column.numeric ? nonblank.filter(row => Number(row.values[index]) !== 0) : nonblank;
      const score = [...candidates].map(field => {
        const matched = informative.filter(row => normalize(row.values[index], column) === normalize(row.source[field], column)).length;
        const allMatched = samples.filter(row => normalize(row.values[index], column) === normalize(row.source[field], column)).length;
        return { field, matched, informative: informative.length, matchRate: informative.length ? matched / informative.length : 0,
          allMatched, comparedRows: samples.length };
      }).filter(x => x.matched > 0).sort((a, b) => b.matchRate - a.matchRate || b.allMatched - a.allMatched).slice(0, 4);
      return { field: column.key, label: column.label, informativeRows: informative.length, candidates: score };
    }) };
  const output = path.join(path.dirname(snapshotFile), 'field-mapping-audit.json');
  fs.writeFileSync(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, sourceOrders: report.sourceOrders, sourceLines: report.sourceLines,
    matchedBaselineLines: samples.length, absentBaselineLines: absent.length, mappingApproved: false,
    columns: report.columns.map(c => ({ label: c.label, informativeRows: c.informativeRows, best: c.candidates[0] })) }));
}
if (require.main === module) audit(process.argv[2], process.argv[3]);
module.exports = { audit };
