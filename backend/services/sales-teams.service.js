// 飞书的销售事业部没有细分 MK 小组，分组以业务确认的名单为准。
const mkDepartment = '销售事业部';
const mkTeams = [
  { name: 'MK内贸一组', names: ['潘文斌'] },
  { name: 'MK内贸二组', names: ['陈琳', '徐逸玲'] },
  { name: 'MK外贸组', names: ['黄朴', '熊雪莲', '占月秀', '周贤邦'] }
];
const grDepartments = ['GR海外代理销售', 'GR国内代理销售'];
const targets = [mkDepartment, ...grDepartments];
// 用户确认的 U9 姓名对应关系，以飞书名单上的成员为准。
const orderAliases = [
  { alias: '靖庆哲', member: '靖哲', group: 'GR海外代理销售' }
];

function salesTeams(snapshot = null) {
  const directory = snapshot?.members;
  const teams = [
    ...mkTeams.map(team => ({ ...team, department: mkDepartment })),
    ...grDepartments.map(name => ({ name, department: name, names: directory?.[name] || [] }))
  ];
  // U9 只有姓名，飞书同名、跨组或与人工标注冲突的情况都留待核对。
  const seen = new Map();
  for (const names of Object.values(directory || {})) {
    for (const name of names) seen.set(name, (seen.get(name) || 0) + 1);
  }
  const byName = new Map();
  for (const team of teams) {
    for (const name of team.names) {
      byName.set(name, seen.get(name) > 1 || byName.has(name) ? null : team.name);
    }
  }
  const aliasesByMember = new Map();
  const canonicalByAlias = new Map();
  for (const { alias, member, group } of orderAliases) {
    if (byName.get(member) !== group) continue;
    if (byName.has(alias) && byName.get(alias) !== group) {
      byName.set(alias, null);
      continue;
    }
    byName.set(alias, group);
    aliasesByMember.set(member, [...(aliasesByMember.get(member) || []), alias]);
    canonicalByAlias.set(alias, member);
  }
  return {
    syncedAt: snapshot?.syncedAt || null,
    groups: teams.map(({ name, department, names }) => ({
      name, department, pending: !directory && department !== mkDepartment,
      members: [...new Set(names)].filter(person => !canonicalByAlias.has(person)).map(person => ({
        name: person,
        ambiguous: !byName.get(person),
        verified: directory?.[department]?.includes(person) ?? false,
        orderAliases: aliasesByMember.get(person) || []
      }))
    })),
    resolve: person => byName.get(person) || null,
    resolveMember(person) {
      const group = byName.get(person);
      return group ? { group, name: canonicalByAlias.get(person) || person } : null;
    }
  };
}

async function readSnapshot(db, scope = 'sales') {
  try {
    const [rows] = await db.query('SELECT members_json, synced_at FROM feishu_directory WHERE scope_key=?', [scope]);
    if (!rows.length) return null;
    return { members: JSON.parse(rows[0].members_json), syncedAt: rows[0].synced_at };
  } catch (error) {
    // 仅在管理员首次成功同步时建表，报表读取不改库。
    if (error.code === 'ER_NO_SUCH_TABLE') return null;
    throw error;
  }
}

module.exports = { salesTeams, readSnapshot, targets, mkDepartment, mkTeams };
