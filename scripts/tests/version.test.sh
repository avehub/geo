#!/usr/bin/env bash
#
# scripts/version.sh 的离线自检（不进 docker，不碰真实仓库）。
# 判据：版本真值源必须覆盖「所有会对外显示版本的地方」，包括 demo 的
# DEMO_APP_VERSION —— 2026-12-12 实测漏掉它导致 main 的 CI 版本核对红。

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/../version.sh"
[[ -f "$SRC" ]] || { echo "找不到 $SRC" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/scripts" "$TMP/apps/desktop/src-tauri" \
         "$TMP/apps/desktop/ui/src/demo/handlers"
cp "$SRC" "$TMP/scripts/version.sh"

write_fixture() {
  local v="$1"
  printf '{"version": "%s"}\n' "$v" > "$TMP/apps/desktop/src-tauri/tauri.conf.json"
  printf '[workspace.package]\nversion = "%s"\n' "$v" > "$TMP/Cargo.toml"
  printf '{"version": "%s"}\n' "$v" > "$TMP/apps/desktop/ui/package.json"
  printf "export const DEMO_APP_VERSION = '%s';\n" "$v" \
    > "$TMP/apps/desktop/ui/src/demo/handlers/app-environment.ts"
}

fail() { printf '✗ %s\n' "$1" >&2; exit 1; }
ok() { printf '✓ %s\n' "$1"; }

# 1) set 必须同步四处（三处清单 + demo 常量）
write_fixture 0.1.0
bash "$TMP/scripts/version.sh" set 9.9.9 >/dev/null
grep -q '"version": "9.9.9"' "$TMP/apps/desktop/src-tauri/tauri.conf.json" \
  || fail "tauri.conf.json 未同步"
grep -q 'version = "9.9.9"' "$TMP/Cargo.toml" || fail "Cargo.toml 未同步"
grep -q '"version": "9.9.9"' "$TMP/apps/desktop/ui/package.json" \
  || fail "ui/package.json 未同步"
grep -q "DEMO_APP_VERSION = '9.9.9'" \
  "$TMP/apps/desktop/ui/src/demo/handlers/app-environment.ts" \
  || fail "demo DEMO_APP_VERSION 未同步"
ok "set 同步四处"

# 2) check 必须把 demo 常量纳入一致性校验（漂移就红）
printf "export const DEMO_APP_VERSION = '0.1.0';\n" \
  > "$TMP/apps/desktop/ui/src/demo/handlers/app-environment.ts"
if bash "$TMP/scripts/version.sh" check >/dev/null 2>&1; then
  fail "demo 常量漂移时 check 仍判绿"
fi
ok "check 捕获 demo 常量漂移"

# 3) 恢复后 check 绿
printf "export const DEMO_APP_VERSION = '9.9.9';\n" \
  > "$TMP/apps/desktop/ui/src/demo/handlers/app-environment.ts"
bash "$TMP/scripts/version.sh" check >/dev/null || fail "恢复后 check 仍红"
ok "四处一致时 check 绿"
