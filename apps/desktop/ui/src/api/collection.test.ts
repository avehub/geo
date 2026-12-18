/**
 * `api/collection.ts` 8 条 wrapper 的**入参键名**回归（走 Tauri 分派分支）。
 *
 * # 为什么单独钉这一族
 * 2026-12-18 现场故障：采集页「任务队列 → 看证据」在桌面端弹
 * `invalid args \`record_id\` for command \`collection_record_get\`: … missing required key record_id`。
 * 根因是**只有 wrapper 的键名漂了**：`collectionRecordGet` 发的是 `{ id }`，
 * 而 Rust handler（`apps/desktop/src-tauri/src/ipc/collection.rs`）收的是 `record_id`。
 * demo handler 当年也写成读 `args.id` ⇒ `mise run web` 一切正常、`mise run dev` 必炸，
 * 而存量测试全在 demo 分支上，所以谁都没红。
 *
 * 因此这里的断言刻意打在**发出去的 args 键名**上（`mockInvoke.lastArgsOf`），
 * 不打返回值：返回值形状是 demo 契约测试的事，键名一致性才是本文件的职责。
 * 键名真值源是 Rust 的 `#[tauri::command]` 形参名（`rename_all = "snake_case"` ⇒ 逐字同名），
 * 全量自动比对见 `api/ipc-arg-parity.test.ts`。
 */
import { describe, expect, it } from 'vitest';

import * as collection from './collection';
import { mockInvoke } from '../test/invoke-mock';

describe('api/collection · wrapper 发出的入参键名与 Rust 形参逐字一致', () => {
  it('collectionRecordGet 发 record_id（不是 id）', async () => {
    mockInvoke.stub('collection_record_get', () => ({ id: 'rec-1', citations: [] }));

    await collection.collectionRecordGet('rec-1');

    expect(mockInvoke.lastArgsOf('collection_record_get')).toEqual({ record_id: 'rec-1' });
  });

  it('collectionRoundGet / collectionRecordList 发 round_id', async () => {
    mockInvoke.stubAlways('collection_round_get', () => ({ round: null, engines: [], tasks: [] }));
    mockInvoke.stubAlways('collection_record_list', () => []);

    await collection.collectionRoundGet('round-1');
    await collection.collectionRecordList('round-1', { engine: 'doubao' });

    expect(mockInvoke.lastArgsOf('collection_round_get')).toEqual({ round_id: 'round-1' });
    expect(mockInvoke.lastArgsOf('collection_record_list')).toEqual({
      round_id: 'round-1',
      filter: { engine: 'doubao' },
    });
  });

  it('collectionBoard / collectionStart / collectionTaskDelete 发 project_id', async () => {
    mockInvoke.stubAlways('collection_board', () => ({ rounds: [], usage: null }));
    mockInvoke.stubAlways('collection_start', () => ({ id: 'round-2' }));
    mockInvoke.stubAlways('collection_task_delete', () => 2);

    await collection.collectionBoard('p-1');
    await collection.collectionStart('p-1', {
      prompt_set_id: 'ps-1',
      engine_scope: ['doubao'],
      repeat_count: 1,
    });
    await collection.collectionTaskDelete('p-1', ['t-1', 't-2']);

    expect(mockInvoke.lastArgsOf('collection_board')).toEqual({ project_id: 'p-1' });
    expect(mockInvoke.lastArgsOf('collection_start')).toEqual({
      project_id: 'p-1',
      options: { prompt_set_id: 'ps-1', engine_scope: ['doubao'], repeat_count: 1 },
    });
    expect(mockInvoke.lastArgsOf('collection_task_delete')).toEqual({
      project_id: 'p-1',
      task_ids: ['t-1', 't-2'],
    });
  });

  it('collectionTaskRetry 发 task_id，collectionEngineLogin 发 engine', async () => {
    mockInvoke.stubAlways('collection_task_retry', () => ({ id: 't-1' }));
    mockInvoke.stubAlways('collection_engine_login', () => undefined);

    await collection.collectionTaskRetry('t-1');
    await collection.collectionEngineLogin('yuanbao');

    expect(mockInvoke.lastArgsOf('collection_task_retry')).toEqual({ task_id: 't-1' });
    expect(mockInvoke.lastArgsOf('collection_engine_login')).toEqual({ engine: 'yuanbao' });
  });
});
