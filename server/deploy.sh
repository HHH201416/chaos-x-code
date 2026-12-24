#!/usr/bin/env bash
# Chaos X Code 云同步服务部署脚本（在服务器 /root/chaos-x-server 内执行）。
# 不包含也不接收任何密码；SSH 认证由部署方临时完成。
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

mkdir -p data logs

if [ ! -f .env ]; then
  JWT_SECRET="$(openssl rand -hex 48)"
  cat > .env <<EOF
PORT=3100
NODE_ENV=production
JWT_SECRET=${JWT_SECRET}
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=30
CHAOS_DB_PATH=./data/chaos.db
CORS_ORIGIN=*
EOF
  chmod 600 .env
  echo "[deploy] 已生成 .env（随机 JWT_SECRET，权限 600）"
else
  chmod 600 .env || true
  echo "[deploy] 复用已有 .env"
fi

echo "[deploy] 安装依赖（npmmirror）..."
npm install --registry=https://registry.npmmirror.com --omit=dev --no-audit --no-fund

echo "[deploy] 启动 / 重启 PM2 进程 chaos-x-server ..."
pm2 restart chaos-x-server --update-env >/dev/null 2>&1 || pm2 start app.js --name chaos-x-server
pm2 save >/dev/null 2>&1 || true

echo "[deploy] 等待端口就绪 ..."
for i in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:3100/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "[deploy] 健康检查："
curl -fsS --max-time 5 http://127.0.0.1:3100/api/health
echo
echo "[deploy] 完成"
