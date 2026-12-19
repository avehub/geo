#!/usr/bin/env bash
# ============================================================================
# 本地联调：把桌面端的数据面指向本机 gdk_geo_admin（Nginx :9000）。
#
# 为什么需要这个脚本：数据面端点与内容公钥都是**编译期**注入
# （remote_service.rs 的 option_env!），没有任何运行期开关。
# 直接 `mise run dev` 会用生产端点 + 空公钥，表现为"远程内容一律回落内置"。
#
# 它只做三件事：
#   ① GDK_DATA_BASE_URL 指向本机 /client/v1（默认 http://127.0.0.1:9000/client/v1）
#   ② GDK_CONTENT_PUBLIC_KEY 从 gdk_geo_admin 的 dev .env 读取（MINISIGN_PUBLIC_KEY）
#   ③ 清掉 GDK_PROD_CONTENT_PUBLIC_KEY，避免"非生产端点 + 生产公钥"被判错配
#
# 🔴 只允许本机端点：这是本地联调入口，不能变成"把开发包指向生产"的后门。
# 🔴 端点必须带 /client/v1：后台根路径会命中 SPA fallback，返回 200 HTML，
#    客户端会报 manifest_invalid（README/runbook 已实测记录）。
#
# 用法：
#   mise run dev:local
#   bash scripts/dev-local.sh --dry-run          # 只打印解析结果
#   GDK_LOCAL_DATA_BASE_URL=http://127.0.0.1:19000/client/v1 bash scripts/dev-local.sh
#   GDK_LOCAL_CONTENT_PUBLIC_KEY=RWS… bash scripts/dev-local.sh
#   GDK_LOCAL_ADMIN_ENV=/path/to/admin.env bash scripts/dev-local.sh
# ============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

DRY_RUN=0
case "${1:-}" in
  --dry-run) DRY_RUN=1 ;;
  "") ;;
  *) echo "用法：bash scripts/dev-local.sh [--dry-run]" >&2; exit 2 ;;
esac

BASE="${GDK_LOCAL_DATA_BASE_URL:-http://127.0.0.1:9000/client/v1}"
ADMIN_ENV="${GDK_LOCAL_ADMIN_ENV:-$ROOT/../gdk_geo_admin/apps/admin-server/.env}"

# ---------- 端点门禁 ----------
case "$BASE" in
  */client/v1) ;;
  *)
    echo "🔴 端点必须形如 http://127.0.0.1:9000/client/v1（缺 /client/v1 会拿到后台 SPA 的 HTML）" >&2
    exit 2 ;;
esac
_host="${BASE#*://}"
_host="${_host%%/*}"
_host="${_host%%:*}"
case "$_host" in
  localhost|127.*|::1|\[::1\]) ;;
  *)
    echo "🔴 拒绝：$BASE 不是本机端点。本脚本只用于本地联调；生产构建请用 pnpm tauri build。" >&2
    exit 2 ;;
esac

# ---------- 内容公钥 ----------
KEY="${GDK_LOCAL_CONTENT_PUBLIC_KEY:-}"
KEY_SOURCE="环境变量 GDK_LOCAL_CONTENT_PUBLIC_KEY"
if [[ -z "$KEY" && -f "$ADMIN_ENV" ]]; then
  KEY="$(sed -n 's/^MINISIGN_PUBLIC_KEY=//p' "$ADMIN_ENV" | tail -1 | tr -d '\r' | sed -e 's/^"//' -e 's/"$//')"
  KEY_SOURCE="$ADMIN_ENV"
fi
if [[ -z "$KEY" ]]; then
  echo "🔴 找不到 dev 内容公钥。请在 $ADMIN_ENV 里配置 MINISIGN_PUBLIC_KEY，" >&2
  echo "   或显式传 GDK_LOCAL_CONTENT_PUBLIC_KEY=RWS…（必须与本地数据面签名成对）。" >&2
  exit 2
fi

echo "[dev-local] 数据面：$BASE"
echo "[dev-local] 内容公钥：${KEY:0:12}…（来源：$KEY_SOURCE）"
echo "[dev-local] 生产公钥：未设置（成对性自检按 non_production 处理）"

export GDK_DATA_BASE_URL="$BASE"
export GDK_CONTENT_PUBLIC_KEY="$KEY"
unset GDK_PROD_CONTENT_PUBLIC_KEY

if (( DRY_RUN )); then
  echo "[dry-run] mise run dev"
  exit 0
fi

exec mise run dev
