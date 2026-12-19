# 启动零解密：后台任务与密钥访问边界（2026-12-18）

## 1. 问题

macOS 开发构建使用 ad-hoc 签名，cdhash 每次重编都会变化；系统钥匙串条目 ACL
绑定创建它的那次构建。应用启动时若后台任务直接调用 `SecretStore::get` 解密
API Key / OAuth token，就会弹「输入登录密码以允许访问钥匙串」的系统授权框。

触发点（修复前）：

- 文章排期器首次 `interval.tick()` 立即执行 `run_due` → `ArticleService::client()`；
- GSC / Bing 每日拉取启动即跑 → `load_stored_token` / `load_bing_api_key`；
- 采集中断续跑启动即跑 → `secret_for_provider()`。

## 2. 不变量

1. **启动零解密**：应用启动阶段不得调用 `SecretStore::get`；后台任务只允许
   `SecretStore::cached()`。
2. **用户动作才授权**：只有用户主动点「生成 / 排一轮 / 重跑 / 测试连接 / 保存 Key」
   等动作，才允许 `get` 并触发系统授权框。
3. **状态查询不解密**：`secret_status` 与站长数据自检的「Bing Key 有没有存」都只用
   `exists()`（只读元数据），不得为了回答「有没有」去 `get`。
4. **不绕过系统安全**：不伪造登录、不读取私有后台接口、不把 Key 落盘或入库。
5. **命令面不变**：复用现有 `secret_*` 与业务命令，不新增 IPC 命令。

## 3. 实现

- `SecretStore` 新增同步方法 `cached(key) -> Option<String>`：纯进程内缓存读取；
  默认返回 `None`，`MemorySecretStore` 与 `KeyringSecretStore` 各自实现。
- 文章排期：`run_due` 先查 `cached`；没有模型 Key 时整轮跳过，排期保持到点，
  下次轮询再试。
- 站长数据：GSC / Bing 后台拉取改用 `cached_*` 读取；冷缓存直接跳过。
  用户触发的自检仍走 `get`。
- 采集续跑：`resume_pending` 先做缓存预检（元宝除外）；任一所需 Key 未缓存
  就整轮跳过，不改变轮次状态。启动任务改为每 60 秒轮询，用户在本进程用过 Key
  后自动继续。
- 采集页：新增非阻塞的「有 N 轮采集尚未完成」提示与「去接入」入口；不弹窗。

## 4. 测试

- `geo-store`：`cached` 的 Memory / Keyring 语义。
- 文章：到点排期 + 冷缓存 → `run_due` 返回 0，`get` 调用次数为 0，排期不推进。
- 站长：GSC / Bing 冷缓存 → 拉取返回 0，HTTP 请求数为 0。
- 采集：冷缓存 → `resume_pending` 返回空，轮次保持 `queued`，`get` 为 0；
  热缓存仍能续跑成功。
- 页面：采集页显示待继续提示，且不出现自动弹窗。

## 5. 本轮已补的 P1

- **并发单飞**：`get` / `set` / `delete` 在同一个进程内排队等前一个钥匙串调用结束；
  拿到闸门后 `get` 会重新查缓存，多个调用不会各自触发一次解密。`exists` 仍保持
  非阻塞（只读元数据，不排在授权框后面）。
- **开发/生产隔离**：debug 构建默认使用 `com.gaodekuai.geo.dev`，release 用
  `com.gaodekuai.geo`；可用 `GEO_KEYCHAIN_SERVICE` 覆盖。
- **站长数据重试**：GSC / Bing 冷缓存或失败时 30 分钟重试，首次成功后回到 24 小时；
  重试仍只读缓存。
- **文章待办提示**：文章管理页对「已到点但后台在等 Key」的排期给出非阻塞提示，
  可一键切到「生成排期」。
- **钥匙串故障细分**：`FailureReason` 拆出 `keychain_timeout` / `keychain_busy` /
  `binary_replaced`，由 `StoreError::Secret` 的 `value` 映射；未知底层失败仍落
  `keychain_unavailable` 兜底（不把上游原文搬上界面）。行内文案分别给「等授权框处理完再重跑 /
  别连点 / 重启应用」的修法；采集页横幅、「去接入」入口与 `keychainFailedEngines` 改为按
  **钥匙串故障族**聚合，新增细分档不会出现「有失败任务、横幅却没有入口」。
- **Bing 凭据存在性不解密**：站长数据「测试连接」只判断 Bing Key 是否已存，原来调用
  `get` 解密（值被丢弃）会白弹一次系统授权框；改为 `exists()`，与 GSC 同一口径。

## 6. 仍未完成

### 6.1 Data Protection Keychain（外部阻塞：需要 provisioned entitlement）

`kSecUseDataProtectionKeychain` 能彻底绕开「重编后条目 ACL 失效」的授权框，但它要求二进制带
`keychain-access-groups` entitlement，而这个 entitlement 只能由 provisioning profile 授权。
本仓库当前是非沙盒、Developer ID 直下载分发，**没有该 profile 的验证条件**——因此不把
「已切 Data Protection」写成已完成，保留 legacy keychain + `com.gaodekuai.geo.dev` 隔离，
并把它登记为需要 Apple Developer 账号的 spike。

有账号后的验收步骤（按序，任一步失败即回退，不开部分开关）：

1. 用带 `keychain-access-groups` 的签名测试包（非 ad-hoc），`codesign -d --entitlements -` 确认生效；
2. `KeyringSecretStore` 的 `exists` / `get` / `set` / `delete` 全部走 Data Protection 路径，
   逐条验证读写删与「条目不存在」语义不变；
3. macOS 26.x 上重编签名后的二进制并重启，确认首次冷读不再弹授权框、也不再出现 `keychain_busy`；
4. 回退方案：legacy keychain + dev service 隔离；生产 service 名 `com.gaodekuai.geo` 不变。

### 6.2 GSC / Bing 进页且 stale 时再拉取（受命令面约束）

当前没有「拉取 GSC/Bing 数据」的独立 IPC 命令：`search_board` 只读库、`search_source_test`
只做自检。现在用 30 分钟缓存重试替代（冷缓存 / 失败后每 30 分钟再试，首次成功后回到 24 小时）。
真要做按需刷新，先走命令契约评审，不顺手新增命令。

## 7. 开发构建固定签名（P0，2026-12-19 已落地）

§1–§5 把「启动后台任务解密」这条路径清干净了；但**用户主动动作**（点生成 / 测试连接 /
保存 Key）仍要解密，而 `tauri dev` 的二进制是 linker 的 ad-hoc 签名，cdhash 每次重编都变，
钥匙串条目 ACL / partition 绑定的是**创建它那次构建**的身份 → 重编后第一次 `get` 必弹
「输入登录密码以允许访问钥匙串」。只靠代码改不动这一层，必须让开发二进制拥有**跨重编不变**
的代码身份。

### 7.1 做法

- `scripts/dev-sign.sh <binary>`：用本机 Developer ID 重签，固定
  `--identifier com.gaodekuai.geo.dev`、`--entitlements apps/desktop/src-tauri/dev.entitlements`
  （只含 `com.apple.security.get-task-allow`，供调试 attach）、`--timestamp=none`（离线可签）。
  指定要求因此变成
  `identifier "com.gaodekuai.geo.dev" and anchor apple generic and certificate leaf[subject.OU] = "<TEAM>"`
  —— 与 cdhash 无关，重编多少次都不变。
- `scripts/dev-run.sh`：作为 `tauri dev --runner` 的 cargo 替身。tauri CLI 调用形如
  `<runner> run --no-default-features --color always -- <应用参数>`，本脚本拆成
  **cargo build → dev-sign → exec 二进制**，应用参数原样透传；Rust 改动由 tauri 的 watcher
  杀掉旧进程再调一次 runner，所以重编循环里不会漏签。
- `.mise.toml`：`mise run dev` 改为 `tauri dev --runner <repo>/scripts/dev-run.sh`；
  另加 `mise run dev:sign`（给已有二进制补签，`-- <path>` 可指别的产物）。
- 身份解析：`GEO_DEV_SIGN_IDENTITY`（完整名）→ `security find-identity -v -p codesigning`
  的第一条 `Developer ID Application`。**都没有就拒绝**（退出码 3）；只有显式
  `GEO_DEV_ALLOW_ADHOC=1` 才退回 ad-hoc，并在 stderr 明说「首读仍可能弹框」——ad-hoc
  正是本节要消掉的弹框来源，不允许静默降级。
- 幂等：`codesign --verify` 通过且 `codesign -dv` 的 `Authority=` 与应用身份一致时跳过重签
  （watch 循环里 cargo 没重编就不必白签 100MB+）。

### 7.2 一次性代价（不是 bug）

1. **codesign 首次使用私钥**：钥匙串会弹一次「codesign 想要访问密钥 developer-id」，
   输一次登录密码并点**始终允许**，之后永久静默。
2. **切换身份后的旧条目**：从 ad-hoc 切到固定身份，`com.gaodekuai.geo.dev` 下的旧条目
   ACL 不认新身份，首读仍会弹一次（或读到 `keychain_busy`）。设置页把 Key 重存一次即可，
   之后重编多少次都不再弹。

### 7.3 边界

- 只覆盖 `mise run dev`（含 `--no-watch`）；直接 `pnpm tauri dev` / IDE 里跑仍是 ad-hoc。
- 不影响发布产物：`tauri build` 的 .app 由发布流水线用 Developer ID + 公证签名（§7 之外的规格），
  本来就是稳定身份。
- 与 §6.1 的关系：本节是**开发机**的缓解（ACL 命中）；Data Protection Keychain 是**更强**的
  根治（条目与二进制签名解耦），仍按 §6.1 的 spike 验收，两者不互相替代。
- 守卫：`scripts/tests/dev-sign.test.sh`（并入 `mise run test`）用 stub 的
  `security` / `codesign` / `cargo` 跑真实脚本，钉住身份解析、codesign 入参、
  已签名跳过、拒绝静默 ad-hoc、`build → sign → run` 顺序与参数切分。

## 8. dev 构建的密钥后端：0600 本机文件（2026-12-19 产品裁定）

§7 的固定签名在**本机**被证伪：`developer-id` 私钥的 ACL 只接受交互式授权，而这台
开发机的系统授权框在远程会话里点不动、CLI 会话也拿不到 UI，`codesign` 一律
`errSecInternalComponent`；`security set-key-partition-list -S apple-tool:,apple: -s -k …`
执行成功（`set=0`）后仍然失败。钥匙串条目的 ACL / partition 绑定「创建它那次构建」的身份，
在无稳定签名的前提下，代码层面绕不过去。

**裁定（产品负责人 2026-12-19 同意）**：debug 构建默认改用 0600 本机文件；
release / 生产**固定**走系统钥匙串，没有任何运行期开关能让生产包落盘。

### 8.1 行为

| 项 | 值 |
| --- | --- |
| 后端选择 | `resolve_secret_backend(debug, GEO_SECRET_BACKEND)`：debug 默认 `DevFile`，release 默认 `Keychain`；`file` / `keychain`（大小写、空白无害）可显式覆盖；认不出的值回落默认 |
| 文件路径 | `GEO_DEV_SECRETS_FILE` → `$XDG_CONFIG_HOME/gdk-geo/dev-secrets.json` → `~/.config/gdk-geo/dev-secrets.json` → 临时目录（无 HOME 的极端环境） |
| 文件格式 | JSON 对象：键是 `secret_ref`（如 `keyring://llm/deepseek`），值是明文密钥 |
| 权限 | 文件 `0600`、新建目录 `0700`；写入走「临时文件 + rename」，先落盘再提交内存 |
| 语义 | 与钥匙串实现同口径：`cached()` 只读进程内缓存；`get` 未命中才读文件；`set` 成功即热缓存；`delete` 失效缓存；`exists` 只查表不解密 |
| 失败 | 文件损坏 / 不可读 → `StoreError::secret("dev_secrets_corrupt" / "dev_secrets_unreadable")`，**不改写文件**（绝不当空表覆盖用户 Key） |

### 8.2 红线例外（明确记录）

这是对 AGENTS 规则 3「API Key 只存系统钥匙串」的**唯一例外**，范围只到 debug 构建；
`AGENTS.md` 规则 3 与 `current-state.md` 已同步加注。生产构建的 `default_secret_store()`
在 `cfg!(debug_assertions) == false` 下只会构造 `KeyringSecretStore`，`GEO_SECRET_BACKEND`
也无法让 release 走文件（该分支按 debug 标志判定，release 默认钥匙串；显式 `file` 仅在
开发排障时使用，发布流水线不设置该变量）。

### 8.3 边界与善后

- 该文件只保护到「本用户可读」：同一账户下的其它进程可以读它——这是 dev 机的已知取舍，
  生产不受影响。
- 旧开发条目仍在 `com.gaodekuai.geo.dev` 这把钥匙串 service 下，切换后不再被读取，
  可留可删（删除会弹一次系统授权框，不建议在无 UI 的会话里操作）。
- `com.gaodekuai.geo.dev` 这个名字继续保留给「显式 `GEO_SECRET_BACKEND=keychain`」的排障路径。
- 守卫：`crates/geo-store/tests/dev_file_secret.rs` 六条——读写删往返、跨实例持久化、
  缓存语义、0600/0700 权限、损坏文件报错且不改写、后端默认与覆盖规则；
  `crates/geo-store/tests/default_backend.rs` 一条，钉住 `state.rs` 的接线。
- 文案（2026-12-19）：设置页与采集接入不再写死「系统钥匙串」——按钮改「保存 Key」，
  说明改「Key 只保存在本机凭据存储里」，zh-CN / en-US 同步；其它仍指向钥匙串的文案
  （站点凭据、站长数据等）在 dev 下同样走文件，但本轮不扩散改动，留待下次一并收口。

