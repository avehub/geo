#!/usr/bin/env bash
# 守护开发构建的固定签名链路（规格 §7）：
#   tauri dev 每次重编出的 `target/debug/geo-desktop` 都必须用**同一个 Developer ID**
#   重新签名，否则它是 linker-signed ad-hoc，cdhash 每次变化 → 钥匙串条目 ACL 失效
#   → 用户每次重编后第一次读 Key 都弹「输入登录密码」系统授权框。
#
# 这里用 stub 的 security / codesign / cargo 跑真实脚本源码，钉住：
#   ① 身份解析（env 优先 → security find-identity → 都没有就拒绝，除非显式允许 ad-hoc）
#   ② codesign 入参（--sign / --identifier / --entitlements / --timestamp=none / --force）
#   ③ 同身份已签过时跳过重签（重编循环里不白签 140MB）
#   ④ 顺序：cargo build → codesign → 启动二进制，且 `run` 标记与 `--color` 不传给应用
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SIGN="$ROOT/scripts/dev-sign.sh"
RUN="$ROOT/scripts/dev-run.sh"
ENT="$ROOT/apps/desktop/src-tauri/dev.entitlements"

bash -n "$SIGN"
bash -n "$RUN"

[[ -f "$ENT" ]] || { echo "FAIL: 缺少 $ENT"; exit 1; }
plutil -lint "$ENT" >/dev/null || { echo "FAIL: entitlements 不是合法 plist"; exit 1; }
plutil -p "$ENT" | grep -q 'get-task-allow' || { echo "FAIL: dev entitlements 应含 get-task-allow"; exit 1; }

STUB="$(mktemp -d "${TMPDIR:-/tmp}/dev-sign-test.XXXXXX")"
trap 'chmod -R u+w "$STUB" 2>/dev/null; rm -rf "$STUB"' EXIT

IDENTITY="Developer ID Application: Test Corp (ABCDE12345)"

cat > "$STUB/security" <<'STUB_EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "find-identity" ]]; then
  if [[ -n "${STUB_NO_IDENTITY:-}" ]]; then
    echo "     0 valid identities found"
  else
    echo "  1) C9EFF1C77C8D2F4ADB6728DD1EF3D76773ECC0AE \"Developer ID Application: Test Corp (ABCDE12345)\""
    echo "     1 valid identities found"
  fi
  exit 0
fi
exit 0
STUB_EOF

# codesign stub：所有调用都落日志；`-dv` 按 STUB_ALREADY_SIGNED 模拟「已用同一身份签过」
cat > "$STUB/codesign" <<'STUB_EOF'
#!/usr/bin/env bash
echo "codesign $*" >> "$STUB_LOG"
for a in "$@"; do
  if [[ "$a" == "-dv" ]]; then
    if [[ -n "${STUB_ALREADY_SIGNED:-}" ]]; then
      echo "Authority=Developer ID Application: Test Corp (ABCDE12345)"
    else
      echo "Signature=adhoc"
    fi
    exit 0
  fi
done
for a in "$@"; do
  if [[ "$a" == "-r-" ]]; then
    echo "designated => identifier \"com.gaodekuai.geo.dev\" and anchor apple generic"
    exit 0
  fi
done
exit 0
STUB_EOF

# cargo stub：metadata 给临时 target 目录，build 只落日志
cat > "$STUB/cargo" <<'STUB_EOF'
#!/usr/bin/env bash
echo "cargo $*" >> "$STUB_LOG"
if [[ "${1:-}" == "metadata" ]]; then
  printf '{"target_directory":"%s"}\n' "$STUB_TARGET"
fi
exit 0
STUB_EOF

chmod +x "$STUB/security" "$STUB/codesign" "$STUB/cargo"
export STUB_LOG="$STUB/calls.log"
export PATH="$STUB:$PATH"

BIN="$STUB/geo-desktop"
: > "$BIN"
chmod +x "$BIN"

run_sign() { STUB_LOG="$STUB/calls.log" "$SIGN" "$@" >/dev/null 2>&1; }

# ── ① 自动解析 Developer ID，并按固定标识 + entitlements 签名 ──────────────
: > "$STUB_LOG"
OUT="$(STUB_LOG="$STUB_LOG" "$SIGN" "$BIN" 2>&1)" || { echo "FAIL: dev-sign.sh 运行失败：$OUT"; exit 1; }
grep -qF -- "--sign $IDENTITY" "$STUB_LOG" || { echo "FAIL: 未用 Developer ID 签名"; cat "$STUB_LOG"; exit 1; }
grep -qF -- "--identifier com.gaodekuai.geo.dev" "$STUB_LOG" || { echo "FAIL: 缺少稳定 identifier"; exit 1; }
grep -qF -- "--entitlements $ENT" "$STUB_LOG" || { echo "FAIL: 未带 entitlements"; exit 1; }
grep -qF -- "--timestamp=none" "$STUB_LOG" || { echo "FAIL: 不该打网络时间戳（离线可签）"; exit 1; }
grep -qF '指定要求：identifier "com.gaodekuai.geo.dev" and anchor apple generic' <<<"$OUT" \
  || { echo "FAIL: 未打印稳定的指定要求（跨重编 DR 不变是本轮的验收点）"; echo "$OUT"; exit 1; }

# ── ② GEO_DEV_SIGN_IDENTITY 优先于 security ───────────────────────────────
: > "$STUB_LOG"
STUB_NO_IDENTITY=1 GEO_DEV_SIGN_IDENTITY="$IDENTITY" "$SIGN" "$BIN" >/dev/null 2>&1 \
  || { echo "FAIL: env 显式身份时不该依赖 security"; exit 1; }
grep -qF -- "--sign $IDENTITY" "$STUB_LOG" || { echo "FAIL: env 身份未生效"; exit 1; }

# ── ③ 同身份已签过 → 跳过重签（保护重编循环的耗时）────────────────────────
: > "$STUB_LOG"
STUB_ALREADY_SIGNED=1 "$SIGN" "$BIN" >/dev/null 2>&1 || { echo "FAIL: 已签名时不该失败"; exit 1; }
grep -q -- "--sign" "$STUB_LOG" && { echo "FAIL: 已用同一身份签过却重签了"; exit 1; }

# ── ④ 没有 Developer ID 且未显式允许 → 必须拒绝（不许悄悄退回 ad-hoc）────
: > "$STUB_LOG"
if STUB_NO_IDENTITY=1 "$SIGN" "$BIN" >"$STUB/out.txt" 2>"$STUB/err.txt"; then
  echo "FAIL: 没有可用身份时应失败"; exit 1
fi
grep -q 'GEO_DEV_SIGN_IDENTITY' "$STUB/err.txt" || { echo "FAIL: 报错要指路 GEO_DEV_SIGN_IDENTITY"; cat "$STUB/err.txt"; exit 1; }
grep -q -- "--sign" "$STUB_LOG" && { echo "FAIL: 拒绝时不得签名"; exit 1; }

# ── ⑤ 显式 GEO_DEV_ALLOW_ADHOC=1 才允许 ad-hoc ───────────────────────────
: > "$STUB_LOG"
if STUB_NO_IDENTITY=1 GEO_DEV_ALLOW_ADHOC=1 "$SIGN" "$BIN" >/dev/null 2>&1; then
  grep -qF -- "--sign -" "$STUB_LOG" || { echo "FAIL: 允许 ad-hoc 时应以 '-' 签名"; exit 1; }
else
  echo "FAIL: GEO_DEV_ALLOW_ADHOC=1 应允许 ad-hoc 兜底"
  exit 1
fi

# ── ⑥ 目标不存在 → 失败 ──────────────────────────────────────────────────
if "$SIGN" "$STUB/does-not-exist" >/dev/null 2>&1; then echo "FAIL: 目标不存在应失败"; exit 1; fi

# ── ⑦ dev-run.sh：build → sign → 启动，且 tauri 的 run/--color 不传给应用 ──
export STUB_TARGET="$STUB/target"
mkdir -p "$STUB_TARGET/debug"
cat > "$STUB_TARGET/debug/geo-desktop" <<'STUB_EOF'
#!/usr/bin/env bash
echo "RUN $*" >> "$STUB_LOG"
STUB_EOF
chmod +x "$STUB_TARGET/debug/geo-desktop"

: > "$STUB_LOG"
"$RUN" run --no-default-features --color always -- --smoke 1 >/dev/null 2>&1 \
  || { echo "FAIL: dev-run.sh 运行失败"; cat "$STUB_LOG"; exit 1; }

L_BUILD="$(grep -n '^cargo build' "$STUB_LOG" | head -1 | cut -d: -f1)"
L_SIGN="$(grep -n -- '--sign' "$STUB_LOG" | head -1 | cut -d: -f1)"
L_RUN="$(grep -n '^RUN' "$STUB_LOG" | head -1 | cut -d: -f1)"
[[ -n "$L_BUILD" && -n "$L_SIGN" && -n "$L_RUN" ]] || { echo "FAIL: 缺少步骤（build=$L_BUILD sign=$L_SIGN run=$L_RUN）"; cat "$STUB_LOG"; exit 1; }
[[ $L_BUILD -lt $L_SIGN && $L_SIGN -lt $L_RUN ]] || { echo "FAIL: 顺序必须是 build → sign → run"; cat "$STUB_LOG"; exit 1; }
grep -q '^cargo build.*--no-default-features' "$STUB_LOG" || { echo "FAIL: cargo build 丢了 --no-default-features"; cat "$STUB_LOG"; exit 1; }
grep -q '^RUN --smoke 1' "$STUB_LOG" || { echo "FAIL: 应用参数未按 -- 之后原样透传"; cat "$STUB_LOG"; exit 1; }
grep -q '^RUN .*--color' "$STUB_LOG" && { echo "FAIL: cargo 的 --color 泄漏给应用了"; exit 1; }

# ── ⑧ 签名失败不能让 dev 起不来（debug 已用 0600 文件存 Key）────────────────
cat > "$STUB/codesign" <<'STUB_EOF'
#!/usr/bin/env bash
echo "codesign $*" >> "$STUB_LOG"
exit 1
STUB_EOF
chmod +x "$STUB/codesign"

: > "$STUB_LOG"
"$RUN" run --no-default-features --color always -- >/dev/null 2>&1 \
  || { echo "FAIL: 签名失败时 dev-run 仍应启动应用"; cat "$STUB_LOG"; exit 1; }
grep -q '^RUN' "$STUB_LOG" || { echo "FAIL: 签名失败后没有启动应用"; cat "$STUB_LOG"; exit 1; }

echo "dev-sign.test.sh PASS"
