/**
 * M3 多引擎采集的 IPC wrapper（8 条命令）。
 *
 * 与 `client.ts` 同族：组件只调这里的具名函数，**不许**直接 `call` / `invoke`。
 * 拆出单独一个模块是因为 `client.ts` 已经接近「单文件约 400 行就拆分」的上限
 * （AGENTS 代码风格），而 M3–M7 一次要加 20 条。分派与错误归一化仍走 `client.ts` 的
 * `call`（唯一分派点，`runtime === 'tauri' ? invoke : demoInvoke`）。
 */
import { call } from './client';
import type {
  CollectionBoard,
  EngineId,
  CollectionRecord,
  CollectionRecordDetail,
  CollectionRound,
  CollectionRoundDetail,
  CollectionStartOptions,
  CollectionTask,
  RecordFilter,
} from './types';

/** 采集页首屏：轮次列表 + 用量看板（一次往返）。 */
export const collectionBoard = (projectId: string) =>
  call<CollectionBoard>('collection_board', { project_id: projectId });

/** 一轮的详情：轮次 + 各引擎执行汇总 + 队列任务（任务与证据都是样本子集）。 */
export const collectionRoundGet = (roundId: string) =>
  call<CollectionRoundDetail>('collection_round_get', { round_id: roundId });

/** 排一轮新采集（demo 只排队、不执行）。 */
export const collectionStart = (projectId: string, options: CollectionStartOptions) =>
  call<CollectionRound>('collection_start', { project_id: projectId, options });

/** 重跑一条失败任务（demo 里推入一条预置证据）。 */
export const collectionTaskRetry = (taskId: string) =>
  call<CollectionTask>('collection_task_retry', { task_id: taskId });

/**
 * 批量删除队列任务（返回删除数）。
 *
 * 终态三档（succeeded / failed / skipped）可删；queued / running 由后端拒（`state/conflict`）。
 * 证据记录**不级联删**（records / citations 保留）；Rust 侧删后对受影响轮次重算口径。
 */
export const collectionTaskDelete = (projectId: string, taskIds: string[]) =>
  call<number>('collection_task_delete', { project_id: projectId, task_ids: taskIds });

/**
 * 打开某个引擎的纯登录窗口（当前只有元宝）。
 *
 * 只启动浏览器、不提交问题；登录态落在本机 profile，之后采集直接复用。
 * demo 后端明确拒绝（`browser/unavailable` + `browser_disabled`）。
 */
export const collectionEngineLogin = (engine: EngineId) =>
  call<void>('collection_engine_login', { engine });

/** 一轮的证据列表行（不含回答全文）。 */
export const collectionRecordList = (roundId: string, filter: RecordFilter = {}) =>
  call<CollectionRecord[]>('collection_record_list', { round_id: roundId, filter });

/**
 * 单条证据的完整快照（回答全文 + 引用 + 截图占位）。
 *
 * 🔴 入参键名是 `record_id`，不是 `id`：Rust 形参就叫 `record_id`
 * （`src-tauri/src/ipc/collection.rs` 的 `collection_record_get`，`rename_all = "snake_case"`
 * ⇒ 键名与形参名逐字相同），与同族的 `round_id` / `task_id` / `project_id` 一个口径。
 * 发成 `{ id }` 时 demo 分支照跑（handler 当年也读 `args.id`），桌面端却必然报
 * `missing required key record_id`——键名一致性由 `api/ipc-arg-parity.test.ts` 全量门禁看着。
 */
export const collectionRecordGet = (recordId: string) =>
  call<CollectionRecordDetail>('collection_record_get', { record_id: recordId });
