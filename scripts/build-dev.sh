#!/usr/bin/env bash
# ============================================================================
# 非生产（dev / prod-like 联调）构建 —— 桌面客户端侧
#
# 对应 gdk_geo_admin 的 plan Task E。三件事必须**成套**，缺一件就会串味：
#   ① GDK_DATA_BASE_URL            数据面端点（remote_service.rs 编译期烘焙）
#   ② GDK_CONTENT_PUBLIC_KEY       该端点的内容签名公钥（与 ① 同属一套环境）
#   ③ --config tauri.dev.conf.json updater 端点 + 窗口标题/productName 的 DEV 标识
#
# 🔴 为什么是编译期注入而不是运行期开关：客户端是**分发出去**的产物，
#    运行期可改端点 == 用户的包能被重定向到任意服务器。所以这里没有任何
#    运行期覆盖入口（不读 env、不读配置文件、不提供 UI 开关）。
#
# 🔴 tauri.dev.conf.json 必须是**纯 JSON**：Tauri 2 的配置 schema 对未知顶层键
#    直接拒收 —— 早期用 `"//": [...]` 写注释会报
#    `Additional properties are not allowed ('//' was unexpected)`。
#    说明文字一律放本脚本 / docs，不要写回配置文件。
#
# 🔴 关于 https 与证书（实测结论，别踩）：客户端的 reqwest 用 `webpki-roots`
#    （Cargo.toml），**只信 Mozilla 公信根、不读系统信任库** → mkcert / 自签证书
#    的本机 https 端点它根本不认。所以：
#      · dev 的 `https://geo-api-dev.gaodekuai.com` 是**形状合法但不可达**的占位
#        （后台的 release-latest.schema.json 强制 url 为 ^https://）；
#      · 客户端的远程同步分支用 wiremock 离线覆盖（tests/remote_service.rs），
#        不依赖真端点；
#      · 真机联调需要 https 时，临时用 hosts + mkcert **手工**做，不进仓库、不进构建。
#
# 用法：
#   GDK_CONTENT_PUBLIC_KEY="RWS…" bash scripts/build-dev.sh
#   # 可选：GDK_DATA_BASE_URL=… 覆盖端点；GDK_PROD_CONTENT_PUBLIC_KEY=… 开启成对性自检
#   bash scripts/build-dev.sh --dry-run   # 只打印将执行的命令与产物路径（脚本测试用）
# ============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

DRY_RUN=0
case "${1:-}" in
  --dry-run) DRY_RUN=1 ;;
  "") ;;
  *) echo "用法：bash scripts/build-dev.sh [--dry-run]" >&2; exit 2 ;;
esac

: "${GDK_CONTENT_PUBLIC_KEY:?🔴 必须显式传入非生产环境的内容签名公钥（与 GDK_DATA_BASE_URL 成套）}"
export GDK_DATA_BASE_URL="${GDK_DATA_BASE_URL:-https://geo-api-dev.gaodekuai.com/client/v1}"
export GDK_CONTENT_PUBLIC_KEY
# 生产公钥：登记后才能做"端点↔公钥"成对性自检（未登记则自检降级为 unknown，如实上报）
export GDK_PROD_CONTENT_PUBLIC_KEY="${GDK_PROD_CONTENT_PUBLIC_KEY:-}"

echo "[build-dev] 数据面端点　：$GDK_DATA_BASE_URL"
echo "[build-dev] 内容公钥　　：${GDK_CONTENT_PUBLIC_KEY:0:12}…（指纹 $(printf '%s' "$GDK_CONTENT_PUBLIC_KEY" | shasum -a 256 | cut -c1-16)）"
echo "[build-dev] 生产公钥登记：${GDK_PROD_CONTENT_PUBLIC_KEY:+已登记}${GDK_PROD_CONTENT_PUBLIC_KEY:-未登记（成对性自检降级为 unknown）}"

# 🔴 生产端点不得被注入到非生产构建里（否则 ① 就失去意义）
case "$GDK_DATA_BASE_URL" in
  *geoapi.gaodekuai.com*)
    echo "🔴 拒绝：GDK_DATA_BASE_URL 指向**生产**数据面。生产构建请用 pnpm tauri build（不注入任何 GDK_*）。" >&2
    exit 2 ;;
esac

# 🔴 真实布局：cargo workspace 的 target 在**仓库根**；tauri CLI 在 apps/desktop/ui 的
#    node_modules 里，而 cwd 必须是 apps/desktop（CLI 只在 cwd 下找 src-tauri/）。
#    以前这里写的是 `cd apps/desktop && pnpm tauri build` —— 那里没有 package.json，必挂。
APP_DIR="$ROOT/apps/desktop"
TAURI_BIN="$APP_DIR/ui/node_modules/.bin/tauri"
CONF="$APP_DIR/src-tauri/tauri.dev.conf.json"
APP="$ROOT/target/release/bundle/macos/搞钱GEO-dev.app"
BIN="$APP/Contents/MacOS/geo-desktop"

if (( DRY_RUN )); then
  echo "[dry-run] cwd=$APP_DIR"
  echo "[dry-run] $TAURI_BIN build --config $CONF --bundles app"
  echo "[dry-run] expected app: $APP"
  echo "[dry-run] self-check bin: $BIN"
  exit 0
fi

[[ -x "$TAURI_BIN" ]] || {
  echo "🔴 找不到 tauri CLI：$TAURI_BIN（先在 apps/desktop/ui 下 pnpm install）" >&2
  exit 2
}

(cd "$APP_DIR" && "$TAURI_BIN" build --config "$CONF" --bundles app)

# ---------- 构建后自检：注入是否真的生效 ----------
# 🔴 不能反过来断言"产物里 0 处生产域名"：PROD_BASE_URL 常量**必须**留在二进制里，
#    它是成对性自检的比对基准（endpoint_key_pairing 要用它判 host）。
#    所以这里做的是**正向**断言：注入的端点确实进了产物。
echo "[build-dev] 构建后自检"
if [[ ! -x "$BIN" ]]; then
  echo "  ❌ 未找到产物：$BIN" >&2
  exit 1
fi
# 🔴 不要写成 `strings ... | grep -q`：本脚本开了 pipefail，grep -q 命中后提前退出，
#    上游 strings 收到 SIGPIPE(141)，整条管道被判失败 → 产物明明有端点却报"没找到"。
TMP_STRINGS="$(mktemp)"
trap 'rm -f "$TMP_STRINGS"' EXIT
strings "$BIN" >"$TMP_STRINGS" 2>/dev/null || true
if grep -qF -- "$GDK_DATA_BASE_URL" "$TMP_STRINGS"; then
  echo "  ✅ 产物内含注入的端点：$GDK_DATA_BASE_URL"
else
  echo "  ❌ 产物内没找到注入的端点：$GDK_DATA_BASE_URL" >&2
  exit 1
fi
BUNDLE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' "$APP/Contents/Info.plist" 2>/dev/null || true)"
if [[ "$BUNDLE_NAME" == *"搞钱GEO-dev"* ]]; then
  echo "  ✅ 产物已套用 tauri.dev.conf.json（CFBundleName=搞钱GEO-dev）"
else
  echo "  ❌ 产物没有套用 DEV 配置（CFBundleName 不是 搞钱GEO-dev）" >&2
  exit 1
fi
echo "[build-dev] 🔴 本产物是**非生产**构建：不得上传到生产 /releases/，不得进正式发布渠道。"
