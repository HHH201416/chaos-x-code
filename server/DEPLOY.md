# Chaos X Code 云同步服务（chaos-x-server）

Node.js + Express + SQLite 实现的账号与多设备同步后端，监听 **3100**，PM2 进程名 **chaos-x-server**。

- 目标目录：`/root/chaos-x-server`
- 访问地址：`http://113.44.38.81:3100`
- 健康检查：`GET /api/health`

> 本文档与仓库内所有文件都不包含服务器密码或任何密钥。`.env` 只在服务器本地生成（权限 600），已被 `.gitignore` 排除。

## 1. 接口清单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/register` | 注册（`email`、`password`、`displayName`）→ `user / accessToken / refreshToken / expiresIn` |
| POST | `/api/auth/login` | 登录 |
| POST | `/api/auth/refresh` | 用 refresh token 轮换新的 access / refresh token |
| POST | `/api/auth/logout` | 吊销 refresh token |
| GET | `/api/auth/me` | 当前用户（Bearer access token） |
| GET | `/api/health` | 健康检查（无需鉴权） |
| POST | `/api/devices/register` | 注册 / 更新设备（`deviceId`、`deviceName`、`platform`） |
| GET | `/api/devices` | 当前账号设备列表 |
| DELETE | `/api/devices/:id` | 删除设备 |
| POST | `/api/sync/push` | 推送变更：`{ deviceId, objects: [{ collection, objectId, payload, updatedAt, deleted?, baseRevision? }] }` |
| GET | `/api/sync/pull?sinceRevision=0` | 增量拉取（`revision > sinceRevision` 的对象） |
| POST | `/api/sync/resolve` | 冲突解决：`{ deviceId, items: [{ collection, objectId, choice: 'local'|'remote'|'merge', payload?, deleted? }] }` |
| DELETE | `/api/account` | 删除账号（Body 需带当前密码） |
| GET | `/api/account/export` | 导出个人数据（JSON） |

## 2. 数据库表

- `users(id, username, email, password_hash, created_at, updated_at, deleted_at)` — 密码使用 bcrypt（cost 10）哈希。
- `devices(id, user_id, device_name, platform, last_seen_at, created_at)`
- `sync_objects(id, user_id, collection, object_id, revision, updated_at, deleted, device_id, payload_json)`，唯一键 `(user_id, collection, object_id)`
- `sync_meta(user_id, last_revision, updated_at)` — 每个用户单调递增的全局 revision。
- `refresh_tokens(id, user_id, token_hash, device_id, expires_at, revoked_at, created_at)` — 仅存 SHA-256 哈希，支持轮换与注销。

## 3. 同步语义

- 允许的集合（白名单）：`projects`、`threads`、`messages`、`todos`、`settings`、`provider_metadata`、`checkpoints`。
- **Token**：access token 为 JWT，有效期 15 分钟（`ACCESS_TOKEN_TTL_SECONDS=900`）；refresh token 为随机不透明字符串，有效期 30 天，每次刷新都会轮换，登出即吊销。
- **默认 last-write-wins**：推送对象不带 `baseRevision` 时直接以最新写入覆盖；或 `baseRevision === 服务端当前 revision` 的顺序更新直接生效。
- **冲突**：`baseRevision` 存在且与服务端当前 revision 不一致（说明其他设备已先修改）→ 该对象不落库，返回在 `conflicts` 列表中，包含 `server`（服务端对象）与 `client`（本地对象）。前端可选择：
  - `local`：保留本地（把本地 payload 强制写成新 revision）
  - `remote`：保留云端（不改服务端，客户端回填服务端版本）
  - `merge`：合并（提交合并后的 payload）
- **删除**：`deleted: true` 作为墓碑参与 revision 递增与增量拉取，客户端据此删除本地对象。
- **敏感数据拦截**：服务端对 payload 的键名做递归检查，出现 `apiKey / token / password / secret / privateKey / vault / env` 等字段直接拒绝（`FORBIDDEN_FIELD`）。此外客户端本地**从未**把 API Key、vault、`.env`、代码工作区文件、签名私钥放入同步集合。
- **日志脱敏**：访问日志只记录 `[时间] 方法 路径 状态码 耗时 uid=<用户 id 前 8 位>`，不记录请求体、`Authorization`、query、邮箱、密码或 Token。

## 4. 部署（在服务器上执行）

```bash
# 1) 上传 server/ 到 /root/chaos-x-server（见仓库根目录脚本或手工 scp）
# 2) 登录服务器后：
cd /root/chaos-x-server
bash deploy.sh          # 首次会生成 .env（随机 JWT_SECRET，chmod 600），npm install，pm2 restart || pm2 start，并做健康检查
```

等价的手工命令：

```bash
cd /root/chaos-x-server
npm install --registry=https://registry.npmmirror.com
pm2 restart chaos-x-server || pm2 start app.js --name chaos-x-server
pm2 save
pm2 list
pm2 logs chaos-x-server --lines 50 --nostream
curl http://113.44.38.81:3100/api/health
```

## 5. 本地测试

```bash
cd server
npm install --registry=https://registry.npmmirror.com
npm test          # 使用临时数据库跑完整接口测试（不会碰生产数据）
```

## 6. 备份与排障

- 数据文件：`/root/chaos-x-server/data/chaos.db`（WAL 模式，备份时同时复制 `-wal` / `-shm` 或先执行 `sqlite3 chaos.db ".backup backup.db"`）。
- 查看日志：`pm2 logs chaos-x-server --lines 50 --nostream`（日志不包含密码 / Token）。
- 修改 JWT_SECRET 会使所有已签发的 access token 失效，但不影响 refresh token 记录（refresh 后重新签发 access token）。
- 升级代码：重新上传文件后在目录内执行 `bash deploy.sh` 即可（会自动复用已有 `.env` 与数据库）。
