#!/usr/bin/env bash
# 守护 `mise run dev:local` 的本地联调链（scripts/dev-local.sh）。
#
# 三条必须成立：
#   ① 端点只能是本机，且必须带 /client/v1（根路径会命中后台 SPA fallback，
#      客户端拿到 200 HTML 后报 manifest_invalid）；
#   ② 内容公钥从 gdk_geo_admin 的 dev .env 读取，缺公钥必须拒绝启动；
#   ③ dry-run 只打印解析结果，不得真的执行 `mise run dev`。
#
# 用法：scripts/tests/dev-local.test.sh   （退出码 0 = 全绿）
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$ROOT/scripts/dev-local.sh"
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
grep -qF "mise run dev" <<<"$OUT" \
  || fail "dry-run 未给出将要执行的启动命令：$OUT"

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

echo "dev-local.test.sh PASS"
