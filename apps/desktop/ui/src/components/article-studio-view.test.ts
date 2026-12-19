import { describe, expect, it } from 'vitest';

import { dueScheduleCount } from './article-studio-view';
import type { ArticleSchedule } from '../api/types';

function schedule(overrides: Partial<ArticleSchedule>): ArticleSchedule {
  return {
    id: 's',
    project_id: 'p',
    template_id: 't',
    freq: 'daily',
    time: '09:30',
    weekday: null,
    enabled: true,
    next_run_at: null,
    last_run_at: null,
    run_count: 0,
    created_at: '2026-09-01T00:00:00Z',
    updated_at: '2026-09-01T00:00:00Z',
    ...overrides,
  };
}

describe('dueScheduleCount', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');

  it('只数启用且 next_run_at 已到点的排期', () => {
    expect(
      dueScheduleCount(
        [
          schedule({ id: 'due', next_run_at: '2026-12-18T11:00:00Z' }),
          schedule({ id: 'future', next_run_at: '2026-12-18T13:00:00Z' }),
          schedule({ id: 'paused', enabled: false, next_run_at: '2026-12-18T11:00:00Z' }),
          schedule({ id: 'never', next_run_at: null }),
        ],
        now,
      ),
    ).toBe(1);
  });

  it('非法时间串不计入，避免把 NaN 当成已到点', () => {
    expect(dueScheduleCount([schedule({ next_run_at: 'not-a-date' })], now)).toBe(0);
  });
});
