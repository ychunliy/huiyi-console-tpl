const { test } = require('node:test');
const assert = require('node:assert/strict');
const { groups, directoryGroups, memberGroups, groupSettings, linkAccount, saveGroupScope } = require('../services/product-permission-groups');

test('Excel groups retain their order, use confirmed Feishu paths and separate domestic and overseas channels', () => {
  const paths = [
    '营销中心 / 电商事业部 / 国内',
    '营销中心 / 电商事业部 / 国内 / 抖音 / 直播组',
    '营销中心 / 电商事业部 / 跨境 / 独立站',
    '营销中心 / 电商事业部 / 跨境 / 亚马逊',
    '研发中心 / 平板结构组',
    '研发中心 / 品牌结构组',
    '其他事业部 / 独立站'
  ];
  const active = paths.map((_, i) => ({ name: '员工' + i, memberKey: String(i).repeat(64), departments: [i] }));
  const snapshot = { members: {
    departments: paths.map(path => ({ path })),
    people: [...active, { name: '停用', memberKey: 'f'.repeat(64), inactive: true, departments: [0] }]
  } };
  const directory = directoryGroups(snapshot);
  assert.equal(groups.length, 16);
  assert.deepEqual(directory.groups.map(g => g.name), [
    '总经办', 'GR国内电商', 'GR海外代理销售', 'GR国内代理销售', '亚马逊', '设计组',
    '海外市场部+独立站', '财务部', 'ID/平面组', '结构组', '项目组', '装配组', 'PMC组', '品质组', '仓储组', '制造中心'
  ]);
  const names = i => memberGroups(directory, active[i].memberKey).map(g => g.name);
  assert.deepEqual(names(0), ['GR国内电商']);
  assert.deepEqual(names(1), ['GR国内电商']);
  assert.deepEqual(names(2), ['海外市场部+独立站']);
  assert.deepEqual(names(3), ['亚马逊']);
  assert.deepEqual(names(4), ['结构组']);
  assert.deepEqual(names(5), ['结构组']);
  assert.deepEqual(names(6), []);
  assert.deepEqual(memberGroups(directory, 'f'.repeat(64)), []);
  snapshot.members.departments.push({ path: paths[4] });
  assert.equal(directoryGroups(snapshot).groups.find(g => g.name === '结构组').ready, false);
});

test('binding requires an active Feishu identifier and does not transfer another account’s link on collision', async () => {
  const id = 'a'.repeat(64);
  const events = [];
  const db = {
    query: async sql => {
      if (sql.startsWith('SELECT id FROM users')) return [[{ id: 7 }]];
      if (sql.startsWith('SELECT members_json')) return [[{ members_json: JSON.stringify({ people: [{ memberKey: id }] }) }]];
      if (sql.startsWith('CREATE TABLE')) return [[]];
      throw new Error(sql);
    },
    getConnection: async () => ({
      beginTransaction: async () => events.push('begin'),
      query: async (sql, args) => {
        if (sql.startsWith('DELETE FROM product_field_account_links')) {
          assert.deepEqual(args, [7]);
          events.push('replace');
        } else {
          assert.deepEqual(args, [7, id, 1]);
          assert.doesNotMatch(sql, /DUPLICATE/);
          throw Object.assign(new Error(), { code: 'ER_DUP_ENTRY' });
        }
      },
      rollback: async () => events.push('rollback'),
      release: () => events.push('release')
    })
  };
  await assert.rejects(linkAccount(db, '7', '张三', 1), { status: 400 });
  await assert.rejects(linkAccount(db, '7', 'b'.repeat(64), 1), { status: 409 });
  assert.deepEqual(events, []);
  await assert.rejects(linkAccount(db, '7', id, 1), { status: 409 });
  assert.deepEqual(events, ['begin', 'replace', 'rollback', 'release']);
});

test('custom scope rejects stale or ambiguous selections without writing anything', async () => {
  const memberKey = 'a'.repeat(64), inactive = 'b'.repeat(64);
  const members = {
    departments: [{ path: '部门A' }, { path: '部门B' }, { path: '部门B' }],
    people: [{ memberKey, departments: [0] }, { memberKey: inactive, departments: [0], inactive: true }]
  };
  const db = { query: async sql => {
    assert.match(sql, /^SELECT members_json/);
    return [[{ members_json: JSON.stringify(members) }]];
  } };
  const scope = { departments: [{ path: '部门A', includeChildren: false }], includeMembers: [], excludeMembers: [] };
  for (const departments of [[{ path: '部门B', includeChildren: true }], [{ path: '已改名', includeChildren: true }]]) {
    await assert.rejects(saveGroupScope(db, '1', { ...scope, departments }, 7), { status: 409 });
  }
  await assert.rejects(saveGroupScope(db, '1', { ...scope, includeMembers: [inactive] }, 7), { status: 409 });
  await assert.rejects(saveGroupScope(db, '1', { ...scope, includeMembers: [memberKey], excludeMembers: [memberKey] }, 7), { status: 400 });
  await assert.rejects(saveGroupScope(db, '1', { ...scope, includeMembers: ['姓名不用于授权'] }, 7), { status: 400 });
  await assert.rejects(saveGroupScope(db, '17', scope, 7), { status: 404 });
});

test('settings expose the same custom member list and group membership as authorization', async () => {
  const key = letter => letter.repeat(64);
  const snapshot = { departments: [{ path: '部门A' }, { path: '部门A / 小组' }, { path: '部门B' }],
    people: [
      { name: '排除', memberKey: key('a'), departments: [1] },
      { name: '加入', memberKey: key('b'), departments: [2] },
      { name: '默认', memberKey: key('c'), departments: [0, 1] },
      { name: '停用', memberKey: key('d'), departments: [0], inactive: true }
    ] };
  const scope = { departments: [{ path: '部门A', includeChildren: true }], includeMembers: [key('b'), key('d')], excludeMembers: [key('a')] };
  const db = { query: async sql => {
    if (sql.startsWith('SELECT members_json')) return [[{ members_json: JSON.stringify(snapshot) }]];
    if (sql.startsWith('SELECT group_id, scope_json')) return [[{ group_id: 1, scope_json: JSON.stringify(scope) }]];
    if (sql.startsWith('SELECT account_id')) return [[{ account_id: 1, member_key: key('a') }, { account_id: 2, member_key: key('b') }]];
    assert.fail(sql);
  } };
  const settings = await groupSettings(db);
  const group = settings.groups[0];
  assert.deepEqual(group.scope, scope);
  assert.equal(group.custom, true);
  assert.deepEqual(group.memberIndices.map(index => settings.people[index].name), ['加入', '默认']);
  assert.deepEqual(settings.bindings.map(row => row.groups), [[], [1]]);
  snapshot.departments[0].path = '部门A已改名';
  const after = await groupSettings(db);
  assert.equal(after.groups[0].issue, 'missing');
  assert.deepEqual(after.bindings.map(row => row.groups), [[], []]);
});
