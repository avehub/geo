/**
 * zh-CN 指标名的中文切换守卫（2026-12-18 产品走查）。
 *
 * 诊断与归因页此前把 `Brand Coverage` / `Share of Voice` 原样写进 zh-CN 词典，
 * 切到中文后这两格仍是英文；报告与行动中心的指标名也有同一份副本。这里锁住
 * 三处消费面，并用递归扫描防止以后再从别的 namespace 漏回来。
 */
import { describe, expect, it } from 'vitest';

import zhCN from './locales/zh-CN';

function collectStrings(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (node === null || typeof node !== 'object') return [];
  return Object.values(node as Record<string, unknown>).flatMap(collectStrings);
}

describe('zh-CN 指标名', () => {
  it('诊断 / 报告 / 归因的覆盖率与提及份额使用中文', () => {
    expect(zhCN.diagnosis.score.coverage).toBe('品牌覆盖率');
    expect(zhCN.diagnosis.score.sov).toBe('提及份额');
    expect(zhCN.diagnosis.trend.coverage).toBe('品牌覆盖率');
    expect(zhCN.diagnosis.alerts.metrics.brand_coverage).toBe('品牌覆盖率');
    expect(zhCN.diagnosis.alerts.metrics.share_of_voice).toBe('提及份额');
    expect(zhCN.diagnosis.competitors.headToHeadNote).toContain('提及份额');
    expect(zhCN.report.metrics.brand_coverage).toBe('品牌覆盖率');
    expect(zhCN.report.metrics.share_of_voice).toBe('提及份额');
    expect(zhCN.action.attribution.metrics.brand_coverage).toBe('品牌覆盖率');
  });

  it('zh-CN 资源树里不再出现英文指标名 Brand Coverage / Share of Voice / SOV', () => {
    const leaked = collectStrings(zhCN).filter((value) =>
      /Brand Coverage|Share of Voice|\bSOV\b/.test(value),
    );
    expect(leaked).toEqual([]);
  });
});
