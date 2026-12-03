/**
 * 自动建档前的模型就绪判定。
 *
 * # 为什么放在 API 层
 * 判定顺序必须镜像 Rust `LlmFactory::config_from_settings`（`state.rs`）：
 * 协议 → 自定义接口地址 / 模型名 → 配置能落到 `LlmConfig` → 再由调用方查钥匙串。
 * 两套顺序不一致时，用户会按提示改完一项又撞下一项；把它做成纯函数就能被单测钉住。
 *
 * # 它只负责“提醒”，不替代后端
 * 真后端在模型不可用时仍会降级建卡（`entity_card_service.rs` 的既有裁定），
 * 这里只决定自动建档开跑前要不要先让用户去配置模型。
 */
import type { AppSettings } from './types';

export type ModelSetupIssue =
  | 'unsupported_protocol'
  | 'missing_base_url'
  | 'missing_model'
  | 'missing_secret';

/**
 * 返回第一个会挡住模型调用的配置问题；全部就绪回 `null`。
 *
 * `secretConfigured` 来自 `secret_status(settings.model.provider).configured`。
 */
export function modelSetupIssue(
  settings: AppSettings,
  secretConfigured: boolean,
): ModelSetupIssue | null {
  const model = settings.model;
  if (model.protocol !== 'openai_compat') {
    return 'unsupported_protocol';
  }
  if (model.provider === 'custom') {
    if ((model.base_url ?? '').trim() === '') {
      return 'missing_base_url';
    }
    if ((model.model ?? '').trim() === '') {
      return 'missing_model';
    }
  }
  if (!secretConfigured) {
    return 'missing_secret';
  }
  return null;
}
