#!/usr/bin/env bash
# 守护非生产构建链（scripts/build-dev.sh + tauri.dev.conf.json）。
#
# 2026-12-18 实测踩到的三个坑，任何一个复发都让 dev 包构建不出来：
#   ① tauri.dev.conf.json 里用 "//" 写注释 → Tauri 2 的配置 schema 拒收
#      `Additional properties are not allowed ('//' was unexpected)`
#   ② `cd apps/desktop && pnpm tauri build` —— 那里没有 package.json；
#      CLI 实际在 apps/desktop/ui/node_modules/.bin/tauri，且 cwd 必须是 apps/desktop
#   ③ createUpdaterArtifacts=true 时，dev 构建末尾因缺 TAURI_SIGNING_PRIVATE_KEY
#      以退出码 1 结束（app 已产出，但脚本判失败）
#
# 用法：scripts/tests/build-dev.test.sh   （退出码 0 = 全绿）
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$ROOT/scripts/build-dev.sh"
CONF="$ROOT/apps/desktop/src-tauri/tauri.dev.conf.json"
fail() { echo "FAIL: $*" >&2; exit 1; }

bash -n "$S" || fail "build-dev.sh 语法错误"

# ---------- ① 配置必须是 Tauri 2 能接受的纯 JSON ----------
python3 - "$CONF" <<'PY' || fail "tauri.dev.conf.json 含 Tauri 2 拒收的键（如 \\"//\\" 注释键）"
import json, sys
d = json.load(open(sys.argv[1]))
assert "//" not in d, '顶层 "//" 注释键会被 Tauri 2 配置 schema 拒绝（Additional properties）'
assert d.get("productName"), "缺 productName（DEV 标识）"
assert d.get("bundle", {}).get("createUpdaterArtifacts") is False, \
    "dev 构建必须关掉 createUpdaterArtifacts（否则缺签名私钥时以退出码 1 结束）"
PY

# ---------- ② 计划阶段：dry-run 不得真的构建 ----------
OUT=$(GDK_CONTENT_PUBLIC_KEY="TEST-ONLY-KEY" "$S" --dry-run 2>&1) \
  || fail "build-dev.sh --dry-run 失败：$OUT"

grep -qE "^\[dry-run\] cwd=.*/apps/desktop$" <<<"$OUT" \
  || fail "dry-run 未把 cwd 固定到 apps/desktop（Tauri 只在该目录找 src-tauri）"
grep -qF "ui/node_modules/.bin/tauri build --config" <<<"$OUT" \
  || fail "dry-run 未使用 apps/desktop/ui 下真实存在的 tauri CLI"
grep -qF -- "--bundles app" <<<"$OUT" \
  || fail "dry-run 未限定 --bundles app（dev 不需要 dmg/公证链）"
grep -qF "target/release/bundle/macos/稿钱GEO-dev.app" <<<"$OUT" \
  || fail "dry-run 的产物路径不对（workspace target 在仓库根，不在 src-tauri/target）"
grep -qF "Contents/MacOS/geo-desktop" <<<"$OUT" \
  || fail "dry-run 的构建后自检二进制路径不对"

# ---------- ③ 自检不得用 `... | grep -q` ----------
# 脚本是 set -o pipefail：上游（strings）在 grep -q 命中后收到 SIGPIPE 退出 141，
# 整条管道被判失败 → 明明产物里有端点却报"没找到"（2026-12-19 实测）。
if grep -nE '^[^#]*\|[[:space:]]*grep -q' "$S"; then
  fail "pipefail 下不能写 \`... | grep -q\`（SIGPIPE 会假失败），改用临时文件或 [[ == *substr* ]]"
fi

# dry-run 输出里不应出现真实执行痕迹
grep -qE "Compiling|Bundling|Finished .*profile" <<<"$OUT" && fail "dry-run 真的开始构建了"

echo "build-dev.test.sh PASS"
