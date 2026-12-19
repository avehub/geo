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
3. **状态查询不解密**：`secret_status` 继续使用 `exists()`（只读元数据）。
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

## 6. 仍未完成

- 生产签名的 Data Protection Keychain / 显式 ACL 评估；这是彻底消除开发构建
  首次冷读授权框的关键一步，需要 Developer ID、entitlement 与打包链路验证。
- 取消 / 超时 / 构建替换的独立用户文案（当前仍统一落在 `keychain_unavailable`）。
- GSC / Bing 进入站长数据页且 stale 时再拉取（当前用 30 分钟重试替代）。
