#!/usr/bin/env bash
#
# `tauri dev --runner scripts/dev-run.sh` 的 runner 包装。
#
# tauri CLI 默认把 runner 当 cargo 用，调用形如：
#   <runner> run --no-default-features --color always -- <应用参数...>
# 这里把其中的 `run` 拆成三步，保证**每次重编后**的二进制都带同一个 Developer ID
# 签名（否则 ad-hoc cdhash 每次变化 → 钥匙串条目 ACL 失效 → 弹「输入登录密码」）：
#   ① cargo build（沿用 tauri 传进来的构建参数）
#   ② scripts/dev-sign.sh（固定身份 + dev.entitlements）
#   ③ exec 编出来的二进制（应用参数原样透传）
#
# 走 `--no-watch` 之外的常规 `mise run dev`：Rust 改动由 tauri CLI 监听 →
# 杀掉旧进程 → 重新调用本 runner → 再 build + 签名，循环里不会漏签。
#
# 环境变量：
#   GEO_DEV_BIN_NAME          二进制名（默认 geo-desktop）
#   GEO_DEV_SIGN_IDENTITY     透传给 dev-sign.sh 的签名身份
#   GEO_DEV_ALLOW_ADHOC=1     没有证书时显式允许 ad-hoc 兜底
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/apps/desktop/src-tauri/Cargo.toml"
BIN_NAME="${GEO_DEV_BIN_NAME:-geo-desktop}"

die() { printf 'dev-run.sh: %s\n' "$1" >&2; exit 1; }

# tauri CLI 传的是 `run <cargo 参数...> -- <应用参数...>`
[[ "${1:-}" == "run" ]] && shift

build_args=()
app_args=()
after_sep=0
for arg in "$@"; do
  if [[ $after_sep -eq 0 && "$arg" == "--" ]]; then
    after_sep=1
    continue
  fi
  if [[ $after_sep -eq 0 ]]; then
    build_args+=("$arg")
  else
    app_args+=("$arg")
  fi
done

# 从构建参数里认出 profile / 交叉目标，好拼产物路径
profile="debug"
target_triple=""
i=0
while [[ $i -lt ${#build_args[@]} ]]; do
  case "${build_args[$i]}" in
    --release)  profile="release" ;;
    --target)   i=$((i + 1)); target_triple="${build_args[$i]:-}" ;;
    --target=*) target_triple="${build_args[$i]#--target=}" ;;
  esac
  i=$((i + 1))
done

# ① 构建（--manifest-path 让 cwd 保持 tauri CLI 给的原样：应用启动后的相对路径语义不变）
cargo build --manifest-path "$MANIFEST" ${build_args[@]+"${build_args[@]}"}

# ② 解析产物路径（workspace 的 target 目录在仓库根，不在 src-tauri 下）
target_dir="$(cargo metadata --manifest-path "$MANIFEST" --format-version 1 --no-deps 2>/dev/null \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])' 2>/dev/null || true)"
[[ -n "$target_dir" ]] || target_dir="${CARGO_TARGET_DIR:-$ROOT/target}"
bin_dir="$target_dir"
[[ -n "$target_triple" ]] && bin_dir="$target_dir/$target_triple"
bin="$bin_dir/$profile/$BIN_NAME"
[[ -x "$bin" ]] || die "找不到构建产物：$bin"

# ③ 固定签名 → 启动
# 签名是**尽力而为**：debug 构建的密钥已改 0600 文件（规格 §8），没有证书 / 钥匙串
# 授权不可用时不该把开发窗口一起拦住，只提示一句继续启动。
if ! "$ROOT/scripts/dev-sign.sh" "$bin"; then
  echo "⚠️  dev-run: 固定签名失败（debug 已用本机文件存 Key，不影响启动；release 不受影响）" >&2
fi
exec "$bin" ${app_args[@]+"${app_args[@]}"}
