/**
 * 任务队列表格的分页页宽。
 *
 * 靶心（2026-12-12 报障）：分页器有「20 / 50 / 100 条每页」的选项，但选 50 之后
 * 表格仍按 20 条铺开 —— `pagination.pageSize` 是**受控值**，会把选择器的变更覆盖掉；
 * 页宽必须交给内部状态（`defaultPageSize`）或用 state 受控，不能写死 `pageSize`。
 */
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import CollectionTaskTable from './CollectionTaskTable';
import type { CollectionTask } from '../api/types';
import { renderWithProviders } from '../test/render';

const TOTAL = 33;
const DEFAULT_PAGE_SIZE = 20;

function makeTasks(): CollectionTask[] {
  return Array.from({ length: TOTAL }, (_, index) => ({
    id: `task-${String(index).padStart(2, '0')}`,
    round_id: 'round-1',
    prompt_id: `prompt-${index}`,
    prompt_text: `页宽走查题目 ${index}`,
    intent: 'category_awareness',
    engine: 'deepseek',
    channel: 'official_api',
    status: 'failed',
    attempt: 1,
    failure_reason: 'blocked',
    record_id: null,
    queued_at: '2026-12-12T01:00:00Z',
    finished_at: '2026-12-12T01:01:00Z',
    latency_ms: 1000,
  }));
}

function renderTable() {
  return renderWithProviders(
    <CollectionTaskTable
      tasks={makeTasks()}
      selectedTaskIds={[]}
      onSelectedChange={() => {}}
      deletePending={false}
      onRequestDelete={() => {}}
      retryPendingId={null}
      onRetry={() => {}}
      onOpenAccess={() => {}}
      onOpenEvidence={() => {}}
    />,
  );
}

/** 表格数据行（去掉表头那一行）。 */
function rowCount(): number {
  return screen.getAllByRole('row').length - 1;
}

describe('CollectionTaskTable · 分页页宽', () => {
  it('把每页条数切到 50 后按 50 条铺开，而不是仍锁在 20 条', async () => {
    const user = userEvent.setup();
    renderTable();

    expect(rowCount()).toBe(DEFAULT_PAGE_SIZE);

    const sizeChanger = document.querySelector('.ant-pagination-options-size-changer');
    expect(sizeChanger, '分页器里没有每页条数选择器').not.toBeNull();
    await user.click((sizeChanger as HTMLElement).querySelector('.ant-select-selector') as HTMLElement);
    const option = await screen.findByTitle('50 条/页');
    await user.click(option);

    await waitFor(() => expect(rowCount()).toBe(TOTAL));
    // 33 条一页装得下 ⇒ 分页器只剩 1 页。
    expect(document.querySelectorAll('.ant-pagination-item')).toHaveLength(1);
  });
});
