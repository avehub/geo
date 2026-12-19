#!/usr/bin/env bash
# 守护 `mise run dev:local` 的本地联调链（scripts/dev-local.sh）。
#
# 必须成立：
#   ① 端点只能是本机，且必须带 /client/v1（根路径会命中后台 SPA fallback，
#      客户端拿到 200 HTML 后报 manifest_invalid）；
#   ② 内容公钥从 gdk_geo_admin 的 dev .env 读取，缺公钥必须拒绝启动；
#   ③ dry-run 只打印解析结果，不得真的启动 Tauri；
#   ④ 更新器也切到本地：tauri.local.conf.json 指向本机 latest-dev.json，
#      且 latest-dev.json 的 version 等于 app 版本（检查更新显示"已是最新"）。
#
# 用法：scripts/tests/dev-local.test.sh   （退出码 0 = 全绿）
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$ROOT/scripts/dev-local.sh"
CONF="$ROOT/apps/desktop/src-tauri/tauri.local.conf.json"
fail() { echo "FAIL: $*" >&2; exit 1; }

bash -n "$S" || fail "dev-local.sh 语法错误"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/admin.env" <<'ENV'
# 仅测试用：dev 内容公钥（真实值在 gdk_geo_admin/apps/admin-server/.env）
MINISIGN_PUBLIC_KEY=RWStyVfs0+NP6eSObS6j7MDV8MDG9HafK2h9lUfPMLGlhy1rAOMmo1b+
ENV

# ---------- ① 读取公钥 + 默认本机端点 ----------
OUT=$(env -u GDK_LOCAL_CONTENT_PUBLIC_KEY -u GDK_CONTENT_PUBLIC_KEY \
  GDK_LOCAL_ADMIN_ENV="$TMP/admin.env" "$S" --dry-run 2>&1) \
  || fail "dry-run 失败：$OUT"
grep -qF "http://127.0.0.1:9000/client/v1" <<<"$OUT" \
  || fail "未解析出本机数据面端点：$OUT"
grep -qF "RWStyVfs0" <<<"$OUT" \
  || fail "未从 admin.env 读到内容公钥：$OUT"
grep -qF "tauri.local.conf.json" <<<"$OUT" \
  || fail "dry-run 未使用本地 Tauri 配置：$OUT"

# ---------- ② 拒绝生产端点 ----------
if env -u GDK_LOCAL_CONTENT_PUBLIC_KEY -u GDK_CONTENT_PUBLIC_KEY \
  GDK_LOCAL_ADMIN_ENV="$TMP/admin.env" \
  GDK_LOCAL_DATA_BASE_URL="https://geo_api.gaodekuai.com/client/v1" \
  "$S" --dry-run >/dev/null 2>&1; then
  fail "生产端点没有被拒绝"
fi

# ---------- ③ 拒绝根路径（必须带 /client/v1）----------
if env -u GDK_LOCAL_CONTENT_PUBLIC_KEY -u GDK_CONTENT_PUBLIC_KEY \
  GDK_LOCAL_ADMIN_ENV="$TMP/admin.env" \
  GDK_LOCAL_DATA_BASE_URL="http://127.0.0.1:9000" \
  "$S" --dry-run >/dev/null 2>&1; then
  fail "缺少 /client/v1 的端点没有被拒绝"
fi

# ---------- ④ 缺公钥必须失败 ----------
if env -u GDK_LOCAL_CONTENT_PUBLIC_KEY -u GDK_CONTENT_PUBLIC_KEY \
  GDK_LOCAL_ADMIN_ENV="$TMP/does-not-exist.env" "$S" --dry-run >/dev/null 2>&1; then
  fail "缺少内容公钥时没有拒绝启动"
fi

# ---------- ⑤ 本地 updater 配置必须是本机且允许 http（仅 dev）----------
[[ -f "$CONF" ]] || fail "缺少 tauri.local.conf.json（本地开发必须把 updater 也切到本机）"
python3 - "$CONF" <<'PY' || fail "tauri.local.conf.json 内容不符合本地联调约束"
import json, sys
c = json.load(open(sys.argv[1]))
u = c.get("plugins", {}).get("updater", {})
eps = u.get("endpoints") or []
assert eps == ["http://127.0.0.1:9000/client/v1/releases/latest-dev.json"], eps
assert u.get("dangerousInsecureTransportProtocol") is True, "本地 http 端点需要显式允许"
assert c.get("bundle", {}).get("createUpdaterArtifacts") is False
PY

# ---------- ⑥ prepare-only 生成当前版本的本地更新清单 ----------
mkdir -p "$TMP/dataplane/releases"
GDK_LOCAL_ADMIN_ENV="$TMP/admin.env" GDK_LOCAL_DATAPLANE_DIR="$TMP/dataplane" \
  env -u GDK_LOCAL_CONTENT_PUBLIC_KEY -u GDK_CONTENT_PUBLIC_KEY "$S" --prepare-only >/dev/null 2>&1 \
  || fail "prepare-only 失败"
[[ -f "$TMP/dataplane/releases/latest-dev.json" ]] || fail "没有生成 latest-dev.json"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' \
  "$ROOT/apps/desktop/src-tauri/tauri.conf.json")"
python3 - "$TMP/dataplane/releases/latest-dev.json" "$VERSION" <<'PY' || fail "latest-dev.json 版本或平台结构不对"
import json, sys
d = json.load(open(sys.argv[1]))
assert d["version"] == sys.argv[2], (d["version"], sys.argv[2])
assert "darwin-aarch64" in d["platforms"]
PY

echo "dev-local.test.sh PASS"
