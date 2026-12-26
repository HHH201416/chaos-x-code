'use strict';
/**
 * 云同步服务接口测试：node --test test/api.test.js
 * 使用临时 SQLite 数据库与随机端口，不触碰生产数据。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-x-server-test-'));
process.env.CHAOS_DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.NODE_ENV = 'test';
process.env.ACCESS_TOKEN_TTL_SECONDS = '900';

const { app, db } = require('../app');

let server;
let base;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(method, url, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, json };
}

const email = `sync-${Date.now()}@example.com`;
const password = 'Test-Passw0rd!';
const deviceA = { deviceId: 'device-a-0001', deviceName: '设备 A', platform: 'windows-x64' };
const deviceB = { deviceId: 'device-b-0002', deviceName: '设备 B', platform: 'windows-x64' };

let sessionA;
let sessionB;
let refreshA2;

test('health 接口可用', async () => {
  const r = await api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.service, 'chaos-x-server');
});

test('注册、重复注册与错误密码', async () => {
  const r = await api('POST', '/api/auth/register', {
    body: { email, password, displayName: '花花', deviceId: deviceA.deviceId },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.user.email, email);
  assert.equal(r.json.user.displayName, '花花');
  assert.ok(r.json.accessToken);
  assert.ok(r.json.refreshToken);
  assert.equal(r.json.expiresIn, 900);
  sessionA = r.json;

  const dup = await api('POST', '/api/auth/register', { body: { email, password } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'EMAIL_TAKEN');

  const bad = await api('POST', '/api/auth/login', { body: { email, password: 'wrong-password' } });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error.code, 'INVALID_CREDENTIALS');

  const shortPw = await api('POST', '/api/auth/register', { body: { email: 'x@example.com', password: '123' } });
  assert.equal(shortPw.status, 400);
});

test('数据库不保存明文密码与明文 refresh token', () => {
  const user = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(email);
  assert.ok(user.password_hash.startsWith('$2'));
  assert.ok(!user.password_hash.includes(password));
  const token = db.prepare('SELECT token_hash FROM refresh_tokens WHERE user_id = ?').all(sessionA.user.id);
  assert.ok(token.length >= 1);
  assert.ok(token.every((t) => t.token_hash.length === 64 && t.token_hash !== sessionA.refreshToken));
});

test('me / refresh 轮换 / logout', async () => {
  const me = await api('GET', '/api/auth/me', { token: sessionA.accessToken });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, email);

  const noAuth = await api('GET', '/api/auth/me');
  assert.equal(noAuth.status, 401);

  const refreshed = await api('POST', '/api/auth/refresh', { body: { refreshToken: sessionA.refreshToken } });
  assert.equal(refreshed.status, 200);
  assert.notEqual(refreshed.json.refreshToken, sessionA.refreshToken);
  refreshA2 = refreshed.json.refreshToken;

  // 旧 refresh token 已被吊销
  const replay = await api('POST', '/api/auth/refresh', { body: { refreshToken: sessionA.refreshToken } });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.error.code, 'REFRESH_INVALID');

  const out = await api('POST', '/api/auth/logout', { body: { refreshToken: refreshA2 } });
  assert.equal(out.status, 200);
  assert.equal(out.json.revoked, true);
  const afterLogout = await api('POST', '/api/auth/refresh', { body: { refreshToken: refreshA2 } });
  assert.equal(afterLogout.status, 401);
});

test('设备注册、列表与删除', async () => {
  const reg = await api('POST', '/api/devices/register', { token: sessionA.accessToken, body: deviceA });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.device.deviceName, '设备 A');

  const regB = await api('POST', '/api/devices/register', { token: sessionA.accessToken, body: deviceB });
  assert.equal(regB.status, 200);

  const list = await api('GET', '/api/devices', { token: sessionA.accessToken });
  assert.equal(list.status, 200);
  assert.equal(list.json.devices.length, 2);

  const del = await api('DELETE', `/api/devices/${deviceB.deviceId}`, { token: sessionA.accessToken });
  assert.equal(del.status, 200);
  const list2 = await api('GET', '/api/devices', { token: sessionA.accessToken });
  assert.equal(list2.json.devices.length, 1);
  const delAgain = await api('DELETE', `/api/devices/${deviceB.deviceId}`, { token: sessionA.accessToken });
  assert.equal(delAgain.status, 404);
});

test('设备 A 推送 7 类集合，设备 B 增量拉取', async () => {
  const objects = [
    { collection: 'projects', objectId: 'p1', payload: { id: 'p1', name: 'AXI', path: 'D:\\AXI', createdAt: '2026-01-01T00:00:00Z', lastOpenedAt: '2026-01-01T00:00:00Z' }, updatedAt: '2026-01-01T00:00:01Z' },
    { collection: 'threads', objectId: 't1', payload: { id: 't1', projectId: 'p1', title: '线程一', providerId: 'deepseek', model: 'deepseek-chat', status: 'idle', createdAt: '2026-01-01T00:00:02Z', updatedAt: '2026-01-01T00:00:02Z' }, updatedAt: '2026-01-01T00:00:02Z' },
    { collection: 'messages', objectId: 'm1', payload: { id: 'm1', threadId: 't1', role: 'user', content: '你好', createdAt: '2026-01-01T00:00:03Z' }, updatedAt: '2026-01-01T00:00:03Z' },
    { collection: 'todos', objectId: 'td1', payload: { id: 'td1', title: '待办一', notes: '', priority: 'high', dueAt: null, completed: false, threadId: null, projectId: 'p1', createdAt: '2026-01-01T00:00:04Z', updatedAt: '2026-01-01T00:00:04Z' }, updatedAt: '2026-01-01T00:00:04Z' },
    { collection: 'settings', objectId: 'chatMode', payload: { key: 'chatMode', value: 'goal' }, updatedAt: '2026-01-01T00:00:05Z' },
    { collection: 'provider_metadata', objectId: 'deepseek', payload: { id: 'deepseek', name: 'DeepSeek', enabled: true, priority: 1, baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', customModels: [] }, updatedAt: '2026-01-01T00:00:06Z' },
    { collection: 'checkpoints', objectId: 'c1', payload: { id: 'c1', threadId: 't1', filePath: 'src/a.ts', tool: 'write_file', additions: 3, deletions: 0, createdAt: '2026-01-01T00:00:07Z', restored: false }, updatedAt: '2026-01-01T00:00:07Z' },
  ];
  const push = await api('POST', '/api/sync/push', {
    token: sessionA.accessToken,
    body: { deviceId: deviceA.deviceId, objects },
  });
  assert.equal(push.status, 200);
  assert.equal(push.json.applied.length, 7);
  assert.equal(push.json.conflicts.length, 0);
  assert.equal(push.json.revision, 7);

  const rowCount = db.prepare('SELECT COUNT(*) AS n FROM sync_objects WHERE user_id = ?').get(sessionA.user.id).n;
  assert.equal(rowCount, 7);

  // 设备 B 登录同一账号后拉取
  const loginB = await api('POST', '/api/auth/login', {
    body: { email, password, deviceId: deviceB.deviceId },
  });
  assert.equal(loginB.status, 200);
  sessionB = loginB.json;

  const pull = await api('GET', '/api/sync/pull?sinceRevision=0&deviceId=device-b-0002', { token: sessionB.accessToken });
  assert.equal(pull.status, 200);
  assert.equal(pull.json.revision, 7);
  assert.equal(pull.json.hasMore, false);
  const byColl = Object.fromEntries(pull.json.objects.map((o) => [o.collection, o]));
  assert.equal(byColl.projects.payload.name, 'AXI');
  assert.equal(byColl.threads.payload.title, '线程一');
  assert.equal(byColl.messages.payload.content, '你好');
  assert.equal(byColl.todos.payload.title, '待办一');
  assert.equal(byColl.settings.payload.value, 'goal');
  assert.equal(byColl.provider_metadata.payload.name, 'DeepSeek');
  assert.equal(byColl.checkpoints.payload.filePath, 'src/a.ts');
});

test('顺序更新（baseRevision 匹配）成功；过期 baseRevision 返回冲突', async () => {
  // 设备 A 基于 revision 1 修改项目 → 成功
  const upd = await api('POST', '/api/sync/push', {
    token: sessionA.accessToken,
    body: {
      deviceId: deviceA.deviceId,
      objects: [{ collection: 'projects', objectId: 'p1', baseRevision: 1, payload: { id: 'p1', name: 'AXI-改', path: 'D:\\AXI' }, updatedAt: '2026-01-01T00:01:00Z' }],
    },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.applied.length, 1);
  assert.equal(upd.json.applied[0].revision, 8);

  // 设备 B 仍基于 revision 1 修改同一项目 → 冲突
  const conflict = await api('POST', '/api/sync/push', {
    token: sessionB.accessToken,
    body: {
      deviceId: deviceB.deviceId,
      objects: [{ collection: 'projects', objectId: 'p1', baseRevision: 1, payload: { id: 'p1', name: 'AXI-B', path: 'D:\\AXI' }, updatedAt: '2026-01-01T00:02:00Z' }],
    },
  });
  assert.equal(conflict.status, 200);
  assert.equal(conflict.json.applied.length, 0);
  assert.equal(conflict.json.conflicts.length, 1);
  assert.equal(conflict.json.conflicts[0].server.payload.name, 'AXI-改');
  assert.equal(conflict.json.conflicts[0].client.payload.name, 'AXI-B');

  // 服务端仍保持 A 的修改
  const pull = await api('GET', '/api/sync/pull?sinceRevision=7', { token: sessionB.accessToken });
  assert.equal(pull.json.objects.length, 1);
  assert.equal(pull.json.objects[0].payload.name, 'AXI-改');

  // 解决冲突：保留本地 → 成为 revision 9
  const resolve = await api('POST', '/api/sync/resolve', {
    token: sessionB.accessToken,
    body: {
      deviceId: deviceB.deviceId,
      items: [{ collection: 'projects', objectId: 'p1', choice: 'local', payload: { id: 'p1', name: 'AXI-B', path: 'D:\\AXI' } }],
    },
  });
  assert.equal(resolve.status, 200);
  assert.equal(resolve.json.resolved[0].revision, 9);
  assert.equal(resolve.json.resolved[0].payload.name, 'AXI-B');

  // 合并：保留服务端字段 + 本地覆盖
  const merge = await api('POST', '/api/sync/resolve', {
    token: sessionA.accessToken,
    body: {
      deviceId: deviceA.deviceId,
      items: [{ collection: 'projects', objectId: 'p1', choice: 'merge', payload: { id: 'p1', name: 'AXI-合并', path: 'D:\\AXI' } }],
    },
  });
  assert.equal(merge.status, 200);
  assert.equal(merge.json.resolved[0].payload.name, 'AXI-合并');

  // 保留云端：不产生新 revision
  const remote = await api('POST', '/api/sync/resolve', {
    token: sessionB.accessToken,
    body: { deviceId: deviceB.deviceId, items: [{ collection: 'projects', objectId: 'p1', choice: 'remote' }] },
  });
  assert.equal(remote.status, 200);
  assert.equal(remote.json.resolved[0].choice, 'remote');
  assert.equal(remote.json.resolved[0].payload.name, 'AXI-合并');
  assert.equal(remote.json.revision, 10);
});

test('无 baseRevision 时按 last-write-wins 覆盖；墓碑删除可被拉取', async () => {
  const lww = await api('POST', '/api/sync/push', {
    token: sessionA.accessToken,
    body: { deviceId: deviceA.deviceId, objects: [{ collection: 'settings', objectId: 'chatMode', payload: { key: 'chatMode', value: 'build' } }] },
  });
  assert.equal(lww.json.applied.length, 1);
  assert.equal(lww.json.applied[0].revision, 11);

  const del = await api('POST', '/api/sync/push', {
    token: sessionA.accessToken,
    body: { deviceId: deviceA.deviceId, objects: [{ collection: 'todos', objectId: 'td1', deleted: true, payload: null }] },
  });
  assert.equal(del.json.applied[0].deleted, true);
  const rev = del.json.revision;

  const pull = await api('GET', `/api/sync/pull?sinceRevision=${rev - 1}`, { token: sessionA.accessToken });
  const tomb = pull.json.objects.find((o) => o.collection === 'todos' && o.objectId === 'td1');
  assert.ok(tomb);
  assert.equal(tomb.deleted, true);
  assert.equal(tomb.payload, null);
});

test('敏感字段与非法集合被拒绝，不落库', async () => {
  const bad = await api('POST', '/api/sync/push', {
    token: sessionA.accessToken,
    body: {
      deviceId: deviceA.deviceId,
      objects: [
        { collection: 'settings', objectId: 'deepseekKey', payload: { key: 'deepseekKey', apiKey: 'sk-should-not-store' } },
        { collection: 'provider_metadata', objectId: 'x', payload: { id: 'x', nested: { password: 'p' } } },
        { collection: 'vault', objectId: 'k', payload: { k: 'v' } },
        { collection: 'env', objectId: 'e', payload: { PATH: 'x' } },
      ],
    },
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.json.applied.length, 0);
  assert.equal(bad.json.rejected.length, 4);
  assert.ok(bad.json.rejected.some((r) => r.code === 'FORBIDDEN_FIELD'));
  const leaked = db.prepare("SELECT COUNT(*) AS n FROM sync_objects WHERE payload_json LIKE '%sk-should-not-store%'").get().n;
  assert.equal(leaked, 0);
});

test('全量应用数据可同步；退出登录保留云端账号与数据', async () => {
  const extra = [
    { collection: 'tool_calls', objectId: 'tc1', payload: { id: 'tc1', threadId: 't1', name: 'read_file', arguments: '{"path":"a.ts"}', status: 'done', result: 'ok', error: null, approvalId: null, checkpointId: null, createdAt: '2026-01-01T00:00:08Z', finishedAt: '2026-01-01T00:00:09Z' }, updatedAt: '2026-01-01T00:00:09Z' },
    { collection: 'plans', objectId: 't1', payload: { threadId: 't1', stepsJson: '[{"title":"步骤一","status":"completed"}]', updatedAt: '2026-01-01T00:00:10Z' }, updatedAt: '2026-01-01T00:00:10Z' },
    { collection: 'tasks', objectId: 'k1', payload: { id: 'k1', threadId: 't1', title: '任务一', status: 'completed', createdAt: '2026-01-01T00:00:11Z', updatedAt: '2026-01-01T00:00:11Z' }, updatedAt: '2026-01-01T00:00:11Z' },
    { collection: 'knowledge_notes', objectId: 'n1', payload: { id: 'n1', title: '笔记', content: '正文', tags: ['x'], createdAt: '2026-01-01T00:00:12Z', updatedAt: '2026-01-01T00:00:12Z' }, updatedAt: '2026-01-01T00:00:12Z' },
    { collection: 'automations', objectId: 'a1', payload: { id: 'a1', name: '每日总结', prompt: '总结', intervalMinutes: 60, enabled: true, lastRunAt: null, createdAt: '2026-01-01T00:00:13Z', updatedAt: '2026-01-01T00:00:13Z' }, updatedAt: '2026-01-01T00:00:13Z' },
    { collection: 'settings', objectId: 'approvalMode', payload: { key: 'approvalMode', value: 'auto' }, updatedAt: '2026-01-01T00:00:14Z' },
    { collection: 'settings', objectId: 'lastWorkspaceId', payload: { key: 'lastWorkspaceId', value: 'p1' }, updatedAt: '2026-01-01T00:00:14Z' },
  ];
  const push = await api('POST', '/api/sync/push', { token: sessionA.accessToken, body: { deviceId: deviceA.deviceId, objects: extra } });
  assert.equal(push.status, 200);
  assert.equal(push.json.rejected.length, 0);
  assert.equal(push.json.applied.length, extra.length);

  // 退出登录：只吊销 refresh token，云端账号与数据保持不变
  const logout = await api('POST', '/api/auth/logout', { body: { refreshToken: sessionA.refreshToken } });
  assert.equal(logout.status, 200);
  assert.equal(logout.json.ok, true);
  const me = await api('GET', '/api/auth/me', { token: sessionA.accessToken });
  assert.equal(me.status, 200, '退出登录后账号仍保存在云端');
  const rows = db.prepare('SELECT COUNT(*) AS n FROM sync_objects WHERE user_id = ?').get(sessionA.user.id).n;
  assert.ok(rows >= 14, `退出登录不得删除云端数据，实际 ${rows}`);

  // 等价于删除 .chaos / 全新设备：重新登录同一账号从 0 拉取，即可拿回全部数据
  const relogin = await api('POST', '/api/auth/login', { body: { email, password, deviceId: 'device-c-0003' } });
  assert.equal(relogin.status, 200);
  const pull = await api('GET', '/api/sync/pull?sinceRevision=0&limit=500&deviceId=device-c-0003', { token: relogin.json.accessToken });
  assert.equal(pull.status, 200);
  const got = new Set(pull.json.objects.map((o) => `${o.collection}/${o.objectId}`));
  for (const k of ['projects/p1', 'threads/t1', 'messages/m1', 'todos/td1', 'settings/chatMode', 'provider_metadata/deepseek', 'checkpoints/c1', 'tool_calls/tc1', 'plans/t1', 'tasks/k1', 'knowledge_notes/n1', 'automations/a1', 'settings/approvalMode', 'settings/lastWorkspaceId']) {
    assert.ok(got.has(k), `重新登录后应拉回 ${k}`);
  }
});

test('导出个人数据与删除账号', async () => {
  const exp = await api('GET', '/api/account/export', { token: sessionA.accessToken });
  assert.equal(exp.status, 200);
  assert.equal(exp.json.user.email, email);
  assert.ok(exp.json.objects.length >= 5);
  assert.ok(exp.json.devices.length >= 1);

  const wrong = await api('DELETE', '/api/account', { token: sessionA.accessToken, body: { password: 'nope' } });
  assert.equal(wrong.status, 403);

  const del = await api('DELETE', '/api/account', { token: sessionA.accessToken, body: { password } });
  assert.equal(del.status, 200);
  assert.equal(del.json.ok, true);

  const after = await api('GET', '/api/auth/me', { token: sessionA.accessToken });
  assert.equal(after.status, 401);

  const login = await api('POST', '/api/auth/login', { body: { email, password } });
  assert.equal(login.status, 401);

  const count = db.prepare('SELECT COUNT(*) AS n FROM sync_objects WHERE user_id = ?').get(sessionA.user.id).n;
  assert.equal(count, 0);
});
