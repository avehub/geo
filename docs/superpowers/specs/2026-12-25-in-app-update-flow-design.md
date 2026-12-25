# 应用内升级（飞书式升级流程）设计

> 日期：2026-12-25 ｜ 状态：已落地 ｜ 范围：`apps/desktop/ui/src/pages/settings/`（关于段）
> 相关：`docs/superpowers/specs/2026-11-10-release-signing-distribution-design.md`（DR-R8）、
> `contracts/remote/schemas/release-latest.schema.json`

## 1. 背景

0.4.x 起客户端已能通过 `plugins.updater.endpoints`（`https://geoapi.gaodekuai.com/client/v1/releases/latest.json`）
**检查到新版本**，但「设置 → 关于」只展示一行「发现新版本 x.y.z」+ 更新日志，**没有任何升级入口**：
用户看得到新版、升不上去。

产品负责人指示：**按飞书客户端的升级逻辑实现**。

飞书桌面端的升级路径（对照）：

1. 设置 → 软件更新 → 检查更新；
2. 有新版本 → 点「立即升级」→ 下载（有进度）并安装；
3. 安装完成 → 点「重启升级」→ 重启应用完成升级；
4. 失败如实提示，可重试。

## 2. 本轮实现

### 2.1 状态机（`pages/settings/update-state.ts`）

```
idle ──(检查更新)──▶ none | checkFailed | available
available ──(立即升级)──▶ downloading ──▶ installing ──▶ ready ──(重启升级)──▶ restarting
downloading / installing / ready / restarting 任一步失败 ──▶ applyFailed ──(重试)──▶ 重新检查
```

- `available` 之前的 `none` / `checkFailed` / `available` 是**一次检查的被动结果**（与隐私政策结果互斥，沿用旧口径）。
- 进入 `downloading` 之后属于**用户主动开始的升级流程**：期间禁用「检查更新」（避免把在途的下载/安装踢下台）；
  点「隐私政策」**不清**升级进度（只清被动检查结果）。
- 平台差异（`tauri-plugin-updater` 的行为）：
  - **Windows**：`update.install()` 会退出当前进程，由 NSIS 安装器自动重启（`restartAfterInstall` 默认 `true`），
    `ready` / `restarting` 走不到；
  - **macOS / Linux**：`install()` 只把新包写回磁盘，必须重启进程才生效 → 给出「重启升级」，调 `relaunch()`。

### 2.2 依赖与权限

| 位置 | 变更 | 理由 |
|---|---|---|
| `apps/desktop/ui/package.json` | `@tauri-apps/plugin-process` ^2.4.0 | 前端调 `relaunch()` |
| `apps/desktop/src-tauri/Cargo.toml` | `tauri-plugin-process = "2"` | Rust 侧注册插件 |
| `apps/desktop/src-tauri/src/lib.rs` | `.plugin(tauri_plugin_process::init())` | 同上 |
| `apps/desktop/src-tauri/capabilities/default.json` | 新增 `process:default` | 允许重启 |

沿用既有 `tauri-plugin-updater` 与 `updater:default`。

🔴 **命令面零新增**：仍 122 条，`api/client.ts` 的 `IPC_COMMANDS`、demo 后端、Rust `generate_handler![]` 均不变。
升级入口只在 `runtime === 'tauri'` 下渲染（与「检查更新」按钮同一条门），demo 模式看不到、也无需模拟。

### 2.3 界面与文案（`pages/settings/UpdatePanel.tsx`）

`UpdatePanel` 是纯展示组件（状态与动作都在 `AboutSection`），`UpdateState` 五段界面：

| 状态 | 界面 |
|---|---|
| `available` | 「发现新版本 x.y.z」+ 更新日志 + **立即升级** |
| `downloading` | 「正在下载更新 {{percent}}%（{{downloaded}} / {{total}}）」+ Progress 进度条 |
| `installing` | 「正在安装更新…」 |
| `ready` | 「更新已安装，重启应用后生效。」+ **重启升级** |
| `restarting` / `applyFailed` | 「正在重启应用…」/「更新失败：{{message}}」+ **重试** |

- 文案全部进词典 `settings.aboutExtra.*`（zh-CN / en-US 两侧同键），组件不写自然语言（规则 7）。
- 总大小未知（`contentLength` 缺省）时只说「正在下载更新…（已下载 {{downloaded}}）」，**不编造百分比**，进度条不显示数字。
- 下载字节数走 `components/format.ts` 的 `bytesText`（`B/KB/MB` 语言中立）。
- 绝对化用语扫描（规则 6）：新增词条不含「最/第一/100%/best」等。

### 2.4 边界（本轮不做）

- **不做自动检查 / 后台轮询**：仍只在用户点「检查更新」时发一次请求（隐私政策 §3.3 / §6 的口径）。
- **不做「自动安装更新」勾选**：需要改 `AppSettings` schema、迁移与 demo 后端，另立。
- **不改法务文本**（见 §4 待办）。

## 3. 测试

`apps/desktop/ui/src/pages/settings/AboutSection.test.tsx` 新增 7 条（`@tauri-apps/plugin-process` 走 `vi.mock`）：

1. 发现新版给出「立即升级」按钮（不只是文字）；
2. 点「立即升级」→ 下载进度百分比 → 安装 → 「重启升级」；
3. 总大小未知时只说正在下载（不显示百分比）；
4. 点「重启升级」调用 `relaunch`；
5. 下载失败如实报错、不假装成功；「重试」重新检查后可再升；
6. 下载中「检查更新」禁用，点「隐私政策」不清掉升级进度；
7. en-US 下升级流程文案为英文。

守卫同步：`src/i18n/no-hardcoded-strings.test.ts` 的 pages 点名清单 29 → 31
（新增 `pages/settings/UpdatePanel.tsx`、`pages/settings/update-state.ts`），抽取面 147 → 149。

## 4. 待办 / 已知缺口

- **法务文本**：用户点「立即升级」会再从更新端点下载安装包（`https://geoapi.gaodekuai.com/releases/...`）。
  `docs/legal/privacy-policy.zh-CN.md` §3.3 / §6 表与 `docs/legal/terms-of-service.zh-CN.md` 第 5 节
  目前只写了「点检查更新时发一次 GET」，应补一句「点立即升级时从同一更新端点下载安装包（仅标准请求头）」。
  ⚠ 本轮未改法务文件（该文件工作区已有别的未提交改动，避免混写集）；上线前须补。
- **真机验收**：需要一台装着旧版（如 0.4.0）的机器点一次「立即升级 → 重启升级」确认版本变成 0.4.2；
  单元测试只覆盖前端状态机与调用顺序，不覆盖签名校验、NSIS 安装与 macOS 包替换。
- **Linux**：部分发行版不支持应用内升级（飞书同样如此），后续按平台给「下载安装包手动安装」分支。
