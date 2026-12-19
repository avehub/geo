#!/usr/bin/env bash
# ============================================================================
# 本地联调：桌面端的**全部远程出口**都指向本机 gdk_geo_admin。
#
# 三处出口分别处理：
#   ① 远程内容数据面：GDK_DATA_BASE_URL=http://127.0.0.1:9000/client/v1
#      （编译期注入，运行期没有开关）
#   ② 内容签名公钥：从 gdk_geo_admin 的 dev .env 读取 MINISIGN_PUBLIC_KEY
#   ③ 更新检查：--config src-tauri/tauri.local.conf.json 把 updater 指向
#      本机 releases/latest-dev.json；脚本同时生成一份"当前版本"清单，
#      所以点击「检查更新」会显示「已是最新版本」，而不是打到生产域名。
#
# 🔴 只允许本机端点：这是本地联调入口，不能变成"把开发包指向生产"的后门。
# 🔴 端点必须带 /client/v1：后台根路径会命中 SPA fallback，返回 200 HTML，
#    客户端会报 manifest_invalid（README/runbook 已实测记录）。
# 🔴 latest-dev.json 是本地开发夹具（version=当前 app 版本），不是发布产物；
#    它只用来让 updater 在本地有一条可达的端点，不会被安装。
#
# 用法：
#   mise run dev:local
#   bash scripts/dev-local.sh --dry-run          # 只打印解析结果
#   bash scripts/dev-local.sh --prepare-only     # 只生成本地 updater 清单
#   GDK_LOCAL_DATA_BASE_URL=http://127.0.0.1:19000/client/v1 bash scripts/dev-local.sh
#   GDK_LOCAL_CONTENT_PUBLIC_KEY=RWS… bash scripts/dev-local.sh
#   GDK_LOCAL_ADMIN_ENV=/path/to/admin.env bash scripts/dev-local.sh
#   GDK_LOCAL_DATAPLANE_DIR=/path/to/client/v1 bash scripts/dev-local.sh
# ============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

MODE=run
case "${1:-}" in
  --dry-run) MODE=dry ;;
  --prepare-only) MODE=prepare ;;
  "") ;;
  *) echo "用法：bash scripts/dev-local.sh [--dry-run|--prepare-only]" >&2; exit 2 ;;
esac

BASE="${GDK_LOCAL_DATA_BASE_URL:-http://127.0.0.1:9000/client/v1}"
ADMIN_ENV="${GDK_LOCAL_ADMIN_ENV:-$ROOT/../gdk_geo_admin/apps/admin-server/.env}"
DATAPLANE_DIR="${GDK_LOCAL_DATAPLANE_DIR:-$ROOT/../gdk_geo_admin/.data/dev-storage/dataplane/client/v1}"
TAURI_CONF="src-tauri/tauri.local.conf.json"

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

# ---------- 本地 updater 清单（当前版本 => 检查更新显示已是最新）----------
prepare_latest() {
  if [[ ! -d "$DATAPLANE_DIR" ]]; then
    echo "🔴 找不到本机数据面目录：$DATAPLANE_DIR" >&2
    echo "   先启动 gdk_geo_admin 的 nginx（docker compose up -d）再跑 dev:local。" >&2
    exit 2
  fi
  mkdir -p "$DATAPLANE_DIR/releases"
  local version
  version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' \
    "$ROOT/apps/desktop/src-tauri/tauri.conf.json")"
  python3 - "$DATAPLANE_DIR/releases/latest-dev.json" "$version" <<'PY'
import datetime, json, sys
dst, version = sys.argv[1], sys.argv[2]
platforms = ("darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-aarch64", "linux-x86_64")
doc = {
    "version": version,
    "notes": "",
    "pub_date": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    "platforms": {
        key: {"signature": "", "url": "http://127.0.0.1:9000/client/v1/releases/"}
        for key in platforms
    },
}
with open(dst, "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
  echo "[dev-local] 本地更新清单：$DATAPLANE_DIR/releases/latest-dev.json（version=$version，检查更新应显示已是最新）"
}

echo "[dev-local] 数据面：$BASE"
echo "[dev-local] 内容公钥：${KEY:0:12}…（来源：$KEY_SOURCE）"
echo "[dev-local] 更新器端点：http://127.0.0.1:9000/client/v1/releases/latest-dev.json"
echo "[dev-local] 生产公钥：未设置（成对性自检按 non_production 处理）"

export GDK_DATA_BASE_URL="$BASE"
export GDK_CONTENT_PUBLIC_KEY="$KEY"
unset GDK_PROD_CONTENT_PUBLIC_KEY

if [[ "$MODE" == dry ]]; then
  echo "[dry-run] $TAURI_CONF -> latest-dev.json"
  echo "[dry-run] tauri dev --config $TAURI_CONF --runner scripts/dev-run.sh"
  exit 0
fi

prepare_latest
if [[ "$MODE" == prepare ]]; then
  exit 0
fi

cd "$ROOT/apps/desktop"
exec ./ui/node_modules/.bin/tauri dev \
  --config "$TAURI_CONF" \
  --runner "$ROOT/scripts/dev-run.sh"
