#!/usr/bin/env bash
#
# 给开发构建的二进制打**固定**代码签名（规格 §7：
# docs/superpowers/specs/2026-12-18-startup-credential-access-design.md）。
#
# 为什么：`tauri dev` 编出来的二进制是 linker 的 ad-hoc 签名，cdhash 每次重编都变；
# 而钥匙串条目 ACL / partition 绑定「创建它那次构建」的身份。重编后第一次解密就弹
# 「输入登录密码以允许访问钥匙串」。用本机 Developer ID 签名后，指定要求（DR）变成
#   identifier "com.gaodekuai.geo.dev" and anchor apple generic and certificate leaf[subject.OU] = <TEAM>
# 跨重编恒定，条目 ACL 一直命中 → 不再弹框。
#
# 用法：
#   scripts/dev-sign.sh <binary> [--identifier com.gaodekuai.geo.dev]
#                                [--entitlements apps/desktop/src-tauri/dev.entitlements]
#
# 身份解析：GEO_DEV_SIGN_IDENTITY（完整名，如 "Developer ID Application: Foo (TEAM)"）
#           → security find-identity -v -p codesigning 里第一条 Developer ID Application。
# 没有身份时**默认拒绝**（退出码 3）；只在显式 GEO_DEV_ALLOW_ADHOC=1 时退回 ad-hoc，
# 因为 ad-hoc 就是本轮要消掉的那类弹框来源，不能悄悄退回去。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEFAULT_ENTITLEMENTS="$ROOT/apps/desktop/src-tauri/dev.entitlements"
DEFAULT_IDENTIFIER="com.gaodekuai.geo.dev"

die() { printf 'dev-sign.sh: %s\n' "$1" >&2; exit "${2:-1}"; }

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

BIN=""
IDENTIFIER="$DEFAULT_IDENTIFIER"
ENTITLEMENTS="$DEFAULT_ENTITLEMENTS"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --identifier)   IDENTIFIER="${2:?--identifier 需要值}"; shift 2 ;;
    --entitlements) ENTITLEMENTS="${2:?--entitlements 需要值}"; shift 2 ;;
    -h|--help)      usage; exit 0 ;;
    -*)             die "未知参数：$1" 2 ;;
    *)              [[ -z "$BIN" ]] || die "一次只能签一个文件" 2; BIN="$1"; shift ;;
  esac
done

[[ -n "$BIN" ]] || die "用法：dev-sign.sh <binary> [--identifier ID] [--entitlements PLIST]" 2
[[ -e "$BIN" ]] || die "找不到目标：$BIN"
[[ -x "$BIN" ]] || die "目标不可执行：$BIN"
[[ -f "$ENTITLEMENTS" ]] || die "找不到 entitlements：$ENTITLEMENTS"

resolve_identity() {
  if [[ -n "${GEO_DEV_SIGN_IDENTITY:-}" ]]; then
    printf '%s' "$GEO_DEV_SIGN_IDENTITY"
    return 0
  fi
  security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' \
    | head -1
}

IDENTITY="$(resolve_identity || true)"
if [[ -z "$IDENTITY" ]]; then
  if [[ "${GEO_DEV_ALLOW_ADHOC:-0}" == "1" ]]; then
    IDENTITY="-"
    echo "⚠️  dev-sign: 没有 Developer ID，按 GEO_DEV_ALLOW_ADHOC=1 退回 ad-hoc；重编后首读仍可能弹系统授权框。" >&2
  else
    die "没有可用的 Developer ID Application 证书：先安装证书，或用 GEO_DEV_SIGN_IDENTITY 指定；确实要用 ad-hoc 请显式 GEO_DEV_ALLOW_ADHOC=1" 3
  fi
fi

# 已经用同一身份签过（cargo 没重编）就跳过，别在 watch 循环里白签 100MB+
if [[ "$IDENTITY" != "-" ]] \
   && codesign --verify --strict "$BIN" >/dev/null 2>&1 \
   && codesign -dv --verbose=4 "$BIN" 2>&1 | grep -qF "Authority=$IDENTITY"; then
  echo "✅ dev-sign: 已用同一身份签过，跳过（$BIN）"
  exit 0
fi

# --timestamp=none：本地开发不联网取时间戳；--force：覆盖 linker 的 ad-hoc 签名
codesign --force --sign "$IDENTITY" \
  --identifier "$IDENTIFIER" \
  --entitlements "$ENTITLEMENTS" \
  --timestamp=none \
  "$BIN" >/dev/null

codesign --verify --strict "$BIN" || die "签名校验失败：$BIN"

REQUIREMENT="$(codesign -d -r- "$BIN" 2>&1 | sed -n 's/^designated => //p')"
echo "✅ dev-sign: $BIN"
echo "   身份：$IDENTITY"
echo "   指定要求：${REQUIREMENT:-<未知>}"
echo "   提示：从 ad-hoc 切到固定身份后，钥匙串里的旧条目 ACL 不认新身份，设置页重存一次 Key 即可（一次性）。"
