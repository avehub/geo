/**
 * 自动建档前的模型就绪判定（纯函数）。
 *
 * 判据必须与 Rust `LlmFactory::config_from_settings` 的顺序一致：
 * 协议 → 自定义接口地址 / 模型名 → 钥匙串。前端只做**提示**，不替代后端校验；
 * 但顺序不一致会让用户按提示改完一项又撞下一项，因此逐条钉住。
 */
import { describe, expect, it } from 'vitest';

import { modelSetupIssue } from './model-access';
import type { AppSettings } from './types';

function settings(overrides: {
  protocol?: AppSettings['model']['protocol'];
  provider?: string;
  baseUrl?: string | null;
  model?: string | null;
}): AppSettings {
  return {
    proxy: null,
    concurrency: { max_parallel: 3, queue_size: 200 },
    rate_limit: { requests_per_minute: 20, min_interval_ms: 1500, retry_max: 3 },
    model: {
      provider: overrides.provider ?? 'deep_seek',
      model: overrides.model ?? null,
      base_url: overrides.baseUrl ?? null,
      protocol: overrides.protocol ?? 'openai_compat',
      temperature: 0.3,
      timeout_secs: 60,
    },
    language: 'zh_cn',
    notify: { on_finish: true, on_risk: true, sound: false },
    storage: { last_export_dir: null },
  };
}

describe('modelSetupIssue', () => {
  it('协议不受支持时先报协议，不把 Key 问题排在前面', () => {
    expect(modelSetupIssue(settings({ protocol: 'anthropic' }), false)).toBe(
      'unsupported_protocol',
    );
  });

  it('自定义服务商缺接口地址 / 模型名时分别报出，且排在钥匙串检查之前', () => {
    expect(modelSetupIssue(settings({ provider: 'custom', baseUrl: null }), false)).toBe(
      'missing_base_url',
    );
    expect(
      modelSetupIssue(
        settings({ provider: 'custom', baseUrl: 'https://gateway.example/v1', model: null }),
        false,
      ),
    ).toBe('missing_model');
  });

  it('配置齐全但钥匙串里没有 Key ⇒ missing_secret', () => {
    expect(modelSetupIssue(settings({}), false)).toBe('missing_secret');
  });

  it('全部就绪时回 null', () => {
    expect(modelSetupIssue(settings({}), true)).toBeNull();
    expect(
      modelSetupIssue(
        settings({
          provider: 'custom',
          baseUrl: 'https://gateway.example/v1',
          model: 'my-model',
        }),
        true,
      ),
    ).toBeNull();
  });
});
