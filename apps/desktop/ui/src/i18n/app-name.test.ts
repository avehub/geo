/**
 * 应用展示名守卫（2026-12-02 产品裁定）：桌面应用名称统一为「稿钱GEO」，
 * 中英文两个 locale 都不得再回退到旧英文名 `GQ-GEO`。
 */
import { describe, expect, it } from 'vitest';

import enUS from './locales/en-US';
import zhCN from './locales/zh-CN';

describe('application display name', () => {
  it('uses 稿钱GEO in both locales', () => {
    expect(zhCN.common.appName).toBe('稿钱GEO');
    expect(enUS.common.appName).toBe('稿钱GEO');
  });
});
