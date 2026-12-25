/**
 * 设置 · 关于段的应用内升级状态机（2026-12-25 · 按飞书客户端升级流程）。
 *
 * 「检查更新」只回答"有没有新版"；真正的升级是三步：
 * 发现新版 →「立即升级」（下载 + 安装）→「重启升级」（重启应用让新包生效）。
 *
 * - `none` / `checkFailed` / `available`：一次检查的**被动结果**（与隐私政策结果互斥）；
 * - `downloading` → `installing` → `ready` → `restarting`：用户点了「立即升级」之后的升级流程；
 * - `applyFailed`：下载 / 安装 / 重启任一步失败，等用户点「重试」。
 *
 * 合成一个状态机而不是两套 state：升级流程每一步都要带着版本号与更新日志显示，
 * 拆开就要在两处各维护一份、迟早漂移。
 *
 * 单独的 `.ts` 模块（不是组件文件）：`react-refresh/only-export-components`
 * 不许一个文件同时导出组件与纯函数。
 */

export type UpdateState =
  | { status: 'idle' }
  | { status: 'none' }
  | { status: 'checkFailed'; message: string }
  | { status: 'available'; version: string; notes: string | null }
  | {
      status: 'downloading';
      version: string;
      notes: string | null;
      downloaded: number;
      total: number | null;
    }
  | { status: 'installing'; version: string; notes: string | null }
  | { status: 'ready'; version: string; notes: string | null }
  | { status: 'restarting'; version: string; notes: string | null }
  | { status: 'applyFailed'; version: string; notes: string | null; message: string };

export interface Release {
  version: string;
  notes: string | null;
}

/** 已经发现的新版信息（检查结果或升级流程里都带着它）；`idle` / `none` / 检查失败时为 `null`。 */
export function releaseOf(state: UpdateState): Release | null {
  switch (state.status) {
    case 'available':
    case 'downloading':
    case 'installing':
    case 'ready':
    case 'restarting':
    case 'applyFailed':
      return { version: state.version, notes: state.notes };
    default:
      return null;
  }
}

/**
 * 升级流程是否进行中。
 *
 * 🔴 进行中不许再点「检查更新」（会把在途的下载 / 安装踢下台），
 *    点「隐私政策」也不清掉进度——那是另一件事，不是一次检查的结果。
 * （`applyFailed` 不算进行中：这时「检查更新」与「重试」都该能点。）
 */
export function isUpgrading(status: UpdateState['status']): boolean {
  return (
    status === 'downloading' ||
    status === 'installing' ||
    status === 'ready' ||
    status === 'restarting'
  );
}

/** updater / process 抛的是普通 Error；统一取一行可读文本。 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
