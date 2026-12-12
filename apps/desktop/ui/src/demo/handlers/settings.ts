/**
 * 设置 / 厂商预设 / 连通性测试这 4 条命令的内存实现（Task 14 · 简报 §A-7）。
 * 真值源 `apps/desktop/src-tauri/src/services/settings_service.rs`（下称 service）：
 * `settings_get` ← `get()`(:111-117)、`settings_update` ← `update()`(:124-140)、
 * `llm_providers` ← `providers()`(:143-148)、`llm_provider_test` ← `provider_test()`(:196-245)
 * 与 `client_for()`(:248-263)。
 *
 * # 为什么 `llm_*` 两条也在这个文件（简报 §A-7）
 * 计划正文只点名了 `settings.ts` / `secret.ts` / `export.ts`。`llm_providers` 与
 * `llm_provider_test` 读的都是**同一份** `db.settings.providers`（厂商预设表），而在 Rust 侧
 * `provider_test` 本来就是 `SettingsService` 的方法、与 `get()/update()` 同一个模块 ⇒ 放一起。
 * `secret.ts` 只 import 本文件的 `requireKnownProvider`（`parse_provider` 的替身），依赖单向。
 *
 * # 🔴 读写不对称是**故意的**（简报 A-3 · service:111-140）
 * - **读宽容**：`get()` 一律归一化 `model.provider`，注释逐字「库里存了认不出的值就
 *   **回落默认厂商**，不让应用起不来」；回落只发生在**返回值**上，不回写库。
 * - **写严格**：`update()` 先体检后落库，任何一项越界就**整批拒绝**。
 *
 * # 🔴 只镜像两条体检（简报 A-4；其余每条都进了报告的异常表）
 * `validate_settings()`(:292-384) 一共 13 项判据（2026-11-07 起含 proxy.url 内嵌凭据判据），demo 只镜像两项：
 * ① `model.provider` 认不出（成员清单**直接读 `db.settings.providers`**，不新造任何常量）；
 * ② `language` 空白。
 * 不镜像的：7 个数值区间(:30-36) + `MAX_MODEL_NAME_CHARS`(:41)（要在前端另造镜像常量，必漂）、
 * `model.base_url` 的 `invalid_format`/`invalid_url`(:357-364) 与 `proxy.url` 的
 * `required`/`invalid_format`(:367-382)（前两条属 spec G5，那条链路要重新设计）。
 * demo 演的是**错误契约**，不当校验器（§B-2③ 的口径）⇒ 越界值一律放行。
 *
 * # 🔴 两级错误模型不许合并（简报 A-2 · service:192-195 的文档注释逐字）
 * 「没配 Key / 配置不全属于**用户要修的问题**，返回错误让前端引导；
 *   网络不通、限流、5xx 属于**测试结果**，用 `ok=false` + 中文原因回给界面」
 * ⇒ `Err`(reject) 与 `ok=false`(resolve) 是两条不同的路。本轮只演 `Err` 那一支
 * （`llm/missing_secret`）+ 成功支；`ok=false` 需要一个「失败注入开关」⇒ 不演（归 Plan B）。
 * 也因此 `LlmTestResult.message` 在 demo 里**恒为 null**——它装的是中文原因，
 * 写进来就踩门禁 7（本目录非注释 CJK 必须为 0）。
 *
 * # 🔴 `llm_provider_test` 的失败顺序照抄 `state.rs:72-119`（Task 14 复审 Minor 2）
 * ① `unknown_provider`（`value` = 用户填的非法串）→ ② **仅当**被测厂商是 `custom`：
 * `base_url` 空白 ⇒ `missing_base_url`、`model` 空白 ⇒ `missing_model`（两者 `value` 都是
 * `provider.as_str()`，即字符串 `"custom"`）→ ③ 取 Key，不存在/空白 ⇒ `MissingSecret`。
 * ② 是**纯配置推导**（`config_from_settings` 里两条空白检查），发生在取 Key **之前** ⇒ 先于 ③；
 * 它与 A-4 已授权的 `language` 空白检查**同形**，不是领域算法（AGENTS 规则 9 不涉及）。
 * 预设厂商的 `model` 仍回落 `default_model`（A-6/§B-11 不变）；`custom` 的 `default_model`
 * 本来就是空串（`provider.rs:178` 的 `Custom => ""`，种子 `seed/settings.ts:99` 镜像）⇒ 不回落。
 *
 * # 🔴 用户 bug #5 已在 2026-12-11 修掉（spec G5 落地）
 * 设置页是草稿式（`SettingsPage.tsx` 的 `settings = draft ?? settingsQuery.data`），
 * 用户可能只点了 API Key 旁的「保存」（只写钥匙串）。因此 `llm_provider_test`
 * 现在接受与 `llm_models_list` 同源的草稿入参（协议 / 接口地址 / 模型名），
 * 未点底部「保存设置」也能测；Key 仍按被测厂商读钥匙串。demo 与真后端同口径。
 *
 * # 🔴 不做成本记账（AGENTS 规则 9）
 * `cost_cny` 恒为 0：`ProviderInfo` 的 `input_per_mtok`/`output_per_mtok` 读都不读
 * （Q4 决议不展示价目/记账；那两个字段照端种子值，只是**契约冻结**不许删）。
 * 也不镜像 `CONNECTIVITY_PROMPT`(service:26) 那句中文提示词——demo 不发请求。
 */
import type { AppSettings, LlmTestResult } from '../../api/types';
import type { DemoDb, DemoHandler } from '../types';
import { demoError } from '../types';
import { getDemoDb } from '../db';
import { withLatency } from '../latency';
import {
  asBoolean,
  asModelProtocol,
  asNumber,
  asRecord,
  asString,
  cleanOptional,
} from './shared';

/**
 * `LlmProvider::default()` 的 `as_str()`：`crates/geo-llm/src/provider.rs:67` 的 `#[default]`
 * 落在 `DeepSeek` 上，`#[serde(rename_all = "snake_case")]` ⇒ 稳定 id **带下划线**。
 * 读设置时认不出的值一律回落它（service:111-117）。
 */
const DEFAULT_PROVIDER = 'deep_seek';
/**
 * `LlmProvider::Custom` 的 `as_str()`（`provider.rs:116`）。只有它需要 ② 那两条配置检查
 * （`state.rs:104` 的 `if provider == LlmProvider::Custom`），预设厂商的 base_url/model 都有回落。
 */
export const CUSTOM_PROVIDER = 'custom';

/** 计划正文逐字的那套连通性测试假象：600ms 延迟 + 固定用量，成本恒 0（理由见文件头）。 */
const LLM_TEST_LATENCY_MS = 600;
const LLM_TEST_PROMPT_TOKENS = 12;
const LLM_TEST_COMPLETION_TOKENS = 4;
const LLM_TEST_COST_CNY = 0;

/** 厂商预设表的成员清单（简报 A-4：直接读种子那 7 条，不另造常量）。 */
function providerIds(db: DemoDb): string[] {
  return db.settings.providers.map((info) => info.provider);
}

/**
 * `canonical_provider`(service:286-288) 的替身：认得出就回稳定 id，认不出回 `null`。
 *
 * ⚠ **有据偏离**：真值源走 `LlmProvider::parse`(provider.rs:121-141)，它先把输入
 * trim / 转小写 / 去掉 `_`-`-`与空白，再查 12 条 `PROVIDER_ALIASES` ⇒ `deepseek` / `Deep Seek` /
 * `kimi` 都认。demo 是**逐字相等**判定（成员清单就是预设表那 7 个稳定 id）：
 * 镜像那套归一化就要在前端另造一份别名表（必漂），而 UI 只会发稳定 id
 * （`ProviderSelect` 的选项就来自 `llm_providers`）⇒ 手填别名这条路在界面上不可达。
 */
function canonicalProvider(db: DemoDb, raw: string): string | null {
  return providerIds(db).includes(raw) ? raw : null;
}

/**
 * `parse_provider`(service:270-277) 的替身：**命令入参**认不出 ⇒ `llm/config` + 两键。
 *
 * 🔴 与 `settings_update` 的表单体检（`validation/failed` + 三键）是**同一份数据、只是 code 不同**
 * （注释逐字：「前者走命令入参，后者走表单字段校验」）⇒ 两个 code **绝不混用**。
 * `secret.ts` 的三条命令也走这里（依赖单向：secret → settings，与 Rust 侧同一个 `SettingsService` 对应）。
 */
export function requireKnownProvider(db: DemoDb, raw: string): string {
  const canonical = canonicalProvider(db, raw);
  if (canonical === null) {
    throw demoError('llm/config', { reason: 'unknown_provider', value: raw });
  }
  return canonical;
}

/**
 * 搜索专用 / OAuth 的**非模型**钥匙串位（镜像 `settings_service.rs` 的常量表，逐个逐字）。
 *
 * 它们能存 Key，但绝不能当 `model.provider`——两套命令在 Rust 侧是
 * `parse_secret_provider`（宽）与 `parse_llm_provider`（严）两条路径。
 */
const NON_MODEL_SECRET_PROVIDERS = ['metaso', 'google_oauth', 'gsc', 'bing_oauth', 'bing_wmt'] as const;

/**
 * `parse_secret_provider`(service:512-526) 的替身：模型厂商 **加** 上面五个非模型位。
 *
 * 🔴 只给 `secret_*` 三条命令用。`llm_provider_test` / `llm_models_list` / `settings_update`
 * 仍然走 {@link requireKnownProvider}——把 `metaso` 放进模型厂商清单，
 * 用户就能把「对话模型」切成一个根本没有对话接口的搜索位。
 */
export function requireSecretProvider(db: DemoDb, raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if ((NON_MODEL_SECRET_PROVIDERS as readonly string[]).includes(normalized)) {
    return normalized;
  }
  return requireKnownProvider(db, raw);
}

/**
 * `Option<String>` 入参的收窄：非字符串一律 `null`，**不在这里 trim**
 * ——trim 是 `update()` 的第 ③ 步（service:129-131），顺序照抄。
 */
function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * 把 `Record<string, unknown>` 收窄成一份**完整**的 `AppSettings`。
 *
 * §B-2③ 的口径：脏字段/缺字段一律收敛到合法形状，不在这里当校验器（体检只有 `canonicalProvider`
 * 与 `language` 那两条）。真后端由 serde 在 IPC 边界**拒绝**半包；页面本来就整包提交
 * （设置是段落化存储，半包会把没改的段落冲掉，见 `SettingsPage.tsx` 的头注释）。
 * 数值走 `asNumber`（非有限数 ⇒ 0）⇒ 越界值能存进内存库，这是**已知代价**（异常表 E-13）。
 */
function settingsFromUnknown(raw: Record<string, unknown>): AppSettings {
  const concurrency = asRecord(raw.concurrency);
  const rateLimit = asRecord(raw.rate_limit);
  const model = asRecord(raw.model);
  const notify = asRecord(raw.notify);
  const storage = asRecord(raw.storage);
  const proxyRaw = raw.proxy;
  const proxy = typeof proxyRaw === 'object' && proxyRaw !== null ? asRecord(proxyRaw) : null;

  return {
    // `proxy` 是 `Option<ProxyConfig>`：null 就是 null，不收窄成一份空配置。
    proxy:
      proxy === null
        ? null
        : { enabled: asBoolean(proxy.enabled), url: asNullableString(proxy.url) },
    concurrency: {
      max_parallel: asNumber(concurrency.max_parallel),
      queue_size: asNumber(concurrency.queue_size),
    },
    rate_limit: {
      requests_per_minute: asNumber(rateLimit.requests_per_minute),
      min_interval_ms: asNumber(rateLimit.min_interval_ms),
      retry_max: asNumber(rateLimit.retry_max),
    },
    model: {
      provider: asString(model.provider),
      model: cleanOptional(model.model),
      base_url: cleanOptional(model.base_url),
      // 🔴 与 `provider` 那条**不同**口径：认不出的 provider 是 `settings_update` 的体检项
      // （整批拒绝），而认不出的 protocol 只**收敛**成 `openai_compat`。理由是 `protocol`
      // 在 Rust 侧还不存在（差异 E-48），没有一份真值源规定该拒绝；而半包提交里漏掉这个新字段
      // 是必然发生的（旧草稿、导入的旧 JSON），一律拒绝会把整页设置卡死。
      protocol: asModelProtocol(model.protocol),
      temperature: asNumber(model.temperature),
      timeout_secs: asNumber(model.timeout_secs),
    },
    language: asString(raw.language),
    notify: {
      on_finish: asBoolean(notify.on_finish),
      on_risk: asBoolean(notify.on_risk),
      sound: asBoolean(notify.sound),
    },
    storage: { last_export_dir: cleanOptional(storage.last_export_dir) },
  };
}

/**
 * 库里那份设置的**归一化副本** = `get()`(service:111-117)。
 *
 * 🔴 两个消费者，正好对应真值源的两处：`settings_get` 直接端它出去；
 * `llm_provider_test` 把它当作草稿未覆盖字段的**回落值**（真后端同样先读 `self.get()`）。
 * 归一化只作用于**返回值**：库里那个坏值原样留着（真值源也不回写）。
 */
function storedSettings(db: DemoDb): AppSettings {
  const settings = structuredClone(db.settings.app);
  settings.model.provider = canonicalProvider(db, settings.model.provider) ?? DEFAULT_PROVIDER;
  return settings;
}

/** `settings_get`：读是宽容的（认不出的 provider 回落默认厂商，不让应用起不来）。 */
export const settingsGet: DemoHandler = () => storedSettings(getDemoDb());

/**
 * `settings_update`：写是严格的（service:124-140 那六步，顺序照抄）。
 * ① 体检 → ② 归一化 → ③ trim `proxy.url` → ④ trim `language` → ⑤ 落库 → ⑥ 回归一化后的那份。
 */
export const settingsUpdate: DemoHandler = (args) => {
  const db = getDemoDb();
  const next = settingsFromUnknown(asRecord(args.settings));

  // ①+② 体检与归一化。真值源这里是**两步同一个判据**：`validate_settings` 的
  // `canonical_provider(...).is_none()`(:330-332) 与 `update()` 的
  // `canonical_provider(...).ok_or_else(|| unknown_provider_validation(...))`(:126-128)，
  // 两者的 code 与 params 逐字相同 ⇒ demo 合成一次调用（第二道在真值源里同样不可达）。
  const canonical = canonicalProvider(db, next.model.provider);
  if (canonical === null) {
    // 三键（:281-283 的 `with_param("value", raw)`）：`value` 装**用户填的原串**。
    throw demoError('validation/failed', {
      field: 'model.provider',
      reason: 'unknown_provider',
      value: next.model.provider,
    });
  }
  next.model.provider = canonical;

  // ① 的第二条（:344-346）：`language` 空白 ⇒ 两键。⚠ 顺序照抄，provider 那条在前。
  if (next.language.trim() === '') {
    throw demoError('validation/failed', { field: 'language', reason: 'required' });
  }

  // ③④ 落库前的两处 trim（:129-132）。
  if (next.proxy !== null) {
    next.proxy.url = next.proxy.url === null ? null : next.proxy.url.trim();
  }
  next.language = next.language.trim();

  // ⑤⑥ 整包落库，再把**归一化后的那份**交回去（副本：库里的对象绝不外泄）。
  db.settings.app = next;
  return structuredClone(next);
};

/** `llm_providers`：直接端种子那 7 条预设（service:143-148 的 `LlmProvider::all()` 映射）。 */
export const llmProviders: DemoHandler = () => structuredClone(getDemoDb().settings.providers);

/**
 * 被测厂商用哪个模型名（`client_for`:248-263 + `state.rs:84-91` 的 `config_from_settings`）：
 * - 命令带了草稿 `model` ⇒ 以草稿为准（哪怕当前默认厂商不是它）；
 * - 否则沿用旧判据：被测厂商**就是**当前默认厂商且库里存了非空模型名才用，
 *   不然 `client_for` 会把 `model.model` 置 `None` ⇒ 回落该厂商预设里的 `default_model`。
 */
function modelUnderTest(
  db: DemoDb,
  saved: AppSettings,
  provider: string,
  draftModel?: string | null,
): string {
  const fromDraft = draftModel !== undefined && draftModel !== null;
  const stored = fromDraft ? draftModel : saved.model.model;
  const usable = fromDraft || saved.model.provider === provider;
  if (usable && stored !== null && stored !== undefined && stored.trim() !== '') {
    return stored.trim();
  }
  return db.settings.providers.find((info) => info.provider === provider)?.default_model ?? '';
}

/** 命令入参里的可选文本：`undefined` / `null` = 未传（沿用已保存值），空串 = 明确清空。 */
function optionalDraftString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : undefined;
}

/**
 * `llm_provider_test`：demo 不发请求，600ms 后回一套固定的成功假象；失败顺序照抄
 * `state.rs:72-119`（① `unknown_provider` → ② `custom` 的 `missing_base_url`/`missing_model`
 * → ③ `missing_secret`），三条都是 reject，绝不混进 `ok=false` 那一支。
 *
 * 🔴 2026-12-11 起优先使用命令入参里的**草稿**（协议 / 接口地址 / 模型名），
 * 与真后端 `provider_test_with_draft` 同口径：只点 API Key 旁的「保存」也能测，
 * 不需要先点底部的「保存设置」。Key 仍按被测厂商读钥匙串。
 */
export const llmProviderTest: DemoHandler = async (args) => {
  const db = getDemoDb();
  // ① 命令入参那条路 ⇒ `llm/config` + reason=unknown_provider（service:270-277）。
  const provider = requireKnownProvider(db, asString(args.provider));
  const saved = storedSettings(db);
  const draftBaseUrl = optionalDraftString(args.base_url);
  const draftModel = optionalDraftString(args.model);
  // 协议今天不参与 demo 的配置推导（真后端只认 openai_compat，非该值时由
  // `config_from_settings` 报 unsupported_protocol；demo 不发请求，不演这一支）。

  // ② `custom` 的配置推导（`state.rs:104-118`）。草稿优先，`null`/缺省才读库里那份。
  if (provider === CUSTOM_PROVIDER) {
    const preset = db.settings.providers.find((info) => info.provider === provider);
    const effectiveBaseUrl =
      draftBaseUrl === undefined ? saved.model.base_url : draftBaseUrl;
    // `config.base_url` = 草稿 / 库里的覆盖值（trim 后非空才生效），否则回落厂商预设（custom 是空串）。
    const baseUrl = (effectiveBaseUrl ?? '').trim() || (preset?.base_url ?? '').trim();
    if (baseUrl === '') {
      throw demoError('llm/config', { reason: 'missing_base_url', value: provider });
    }
    if (modelUnderTest(db, saved, provider, draftModel).trim() === '') {
      throw demoError('llm/config', { reason: 'missing_model', value: provider });
    }
  }

  // ③ service:256-261：Key 不存在/空白 ⇒ `LlmError::MissingSecret`。demo 的库里只有
  // `configured` 这个布尔（**没有值字段**，AGENTS 规则 3），「空白串算未配」由 `secret_set`
  // 那一侧的 trim 保证 ⇒ 这里读布尔就是等价判据。
  if (!db.secrets.some((row) => row.provider === provider && row.configured)) {
    // 契约给这条码登记的 params 是**空数组** ⇒ 一个键都不许加（provider 前端自己知道）。
    throw demoError('llm/missing_secret');
  }

  await withLatency(LLM_TEST_LATENCY_MS);

  const result: LlmTestResult = {
    ok: true,
    model: modelUnderTest(db, saved, provider, draftModel),
    latency_ms: LLM_TEST_LATENCY_MS,
    prompt_tokens: LLM_TEST_PROMPT_TOKENS,
    completion_tokens: LLM_TEST_COMPLETION_TOKENS,
    cost_cny: LLM_TEST_COST_CNY,
    // 恒为 null：demo 不演 `ok=false` 那一支（它装的是中文原因，见文件头）。
    message: null,
  };
  return result;
};
