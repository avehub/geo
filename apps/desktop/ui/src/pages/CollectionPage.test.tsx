/**
 * M3 采集页的页面测试（走**演示假后端 + 真种子**，不是逐命令 stub）。
 *
 * # 为什么走 demo 后端
 * 与 `pages/en-us-page-residual.test.tsx` 同一口径：把 `api/runtime` mock 成 `'demo'`，
 * `api/client.ts` 就会把全部命令分派给 `demo/backend.ts` ⇒ 页面、`api/collection.ts` 的具名
 * wrapper（**args 键名在这里被真分派覆盖**）、handler、种子四层一起走一遍，
 * 与产品负责人在 `mise run web` 里看到的是同一个数据面。
 *
 * # 这里钉的是**界面形态**，不是 handler 行为
 * handler 的算术、幂等与错误码在 `demo/handlers/collection.test.ts`；本文件只管：
 * - 默认选中最新一轮，且"进行中"这一态的提示与空状态都对；
 * - 🔴 三句必须显示的口径说明（样本子集 / 静态值 / 演示不真跑）都在页面上；
 * - 失败任务能就地重跑并长出「看证据」入口；
 * - 排一轮之后界面切到新轮次，停在「排队中」且队列与引擎汇总都是空的。
 *
 * # 2026-12-12 补的四件事（任务队列三改 + 两个报障）
 * - **分页**：一轮任务多于 20 条时按 20 条一页切开，翻页只换表格里的行；
 * - **多选 + 批量删除**：`rowSelection` 勾终态任务 → 卡片右上「删除所选（N）」→
 *   `modal.confirm` → `collection_task_delete`；排队中 / 进行中的行勾不动（后端也会拒删）；
 * - 🔴 **重跑提示诚实化**：后端回的任务仍可能是 `failed`（Key 没配好时重跑只 +1 次尝试），
 *   这时必须报「仍为失败 + 原因」而不是「重跑完成」（报障一）；
 * - 🔴 **登录失败横幅收敛**：横幅的条件里叠了 `engineAccessState`，配好 Key 之后必须消失
 *   （报障二）；元宝是 `browser_login`，扫码登录态本机校验不了 ⇒ 它的横幅保留到重跑成功。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import CollectionPage from './CollectionPage';
import * as collection from '../api/collection';
import { IpcRequestError } from '../api/client';
import { getDemoDb, resetDemoDb } from '../demo/db';
import { SEED_ACTIVE_PROJECT_ID } from '../demo/seed/projects';
import {
  SEED_BASELINE_ROUND_ID,
  SEED_COLLECTION_ROUNDS,
  SEED_COLLECTION_TASKS,
  SEED_ENGINE_RUNS,
  SEED_LIVE_ROUND_ID,
  SEED_RETEST_ROUND_ID,
  SEED_USAGE_BOARD,
} from '../demo/seed/collection-rounds';
import { SEED_COLLECTION_RECORDS } from '../demo/seed/collection-records-retest';
import { renderAtRoute } from '../test/render';
import type { CollectionTask } from '../api/types';

// `client.ts` 只从 `./runtime` 取 `runtime` 这一个绑定（照 `en-us-page-residual.test.tsx` 的做法）。
vi.mock('../api/runtime', () => ({ runtime: 'demo' }));

const ROUTE = `/projects/${SEED_ACTIVE_PROJECT_ID}/collection`;
const PATH = '/projects/:id/collection';

/** 种子里那条可重跑的失败任务（元宝 / 浏览器自动化 / 被拦截）。 */
const RETRYABLE_TASK = SEED_COLLECTION_TASKS.find(
  (task) => task.id === 'demo-task-live-004',
)!;
/** 第 2 轮里成功且有证据的那条（用来走下钻）。 */
const TASK_WITH_RECORD = SEED_COLLECTION_TASKS.find(
  (task) => task.id === 'demo-task-baseline-001',
)!;

function renderPage() {
  return renderAtRoute(<CollectionPage />, PATH, ROUTE);
}

/** 按卡片标题取那张卡（antd 的 Card head 里就是标题文本）。 */
function cardOf(title: string): HTMLElement {
  const card = screen.getByText(title).closest('.ant-card');
  expect(card, `找不到卡片「${title}」`).not.toBeNull();
  return card as HTMLElement;
}

/**
 * 页面加载完。
 *
 * ⚠ 这一页是**两个往返**：`collection_board`（轮次选择器的选项）与 `collection_round_get`
 * （选中那轮的详情）。只等标题或只等选择器回显，都会落在「详情还没到 ⇒ 卡片里是空状态」
 * 那个窗口里（本轮实测踩过）。所以第三个 `findByText` 等的是详情区才有的字段标签。
 */
function sectionOf(title: string): HTMLElement {
  const section = screen.getByText(title).closest('section');
  expect(section, `找不到区块「${title}」`).not.toBeNull();
  return section as HTMLElement;
}

async function waitLoaded() {
  await screen.findByRole('heading', { name: '多引擎采集' });
  await screen.findByText(SEED_COLLECTION_ROUNDS[3].label);
  await screen.findByText('计划查询');
}

/** 切到某一轮：开轮次选择器 → 点那条选项（选项带 `aria-selected`，回显那条没有）。 */
async function selectRound(user: ReturnType<typeof userEvent.setup>, roundId: string) {
  const round = SEED_COLLECTION_ROUNDS.find((entry) => entry.id === roundId);
  expect(round).toBeDefined();

  await user.click(within(cardOf('采集轮次')).getByRole('combobox'));
  const options = (await screen.findAllByTitle(new RegExp(round!.label))).filter((element) =>
    element.hasAttribute('aria-selected'),
  );
  expect(options, `下拉里没有「${round!.label}」这一项`).toHaveLength(1);
  await user.click(options[0]);
}

/** 某张表的数据行数（去掉表头那一行）。 */
function dataRowCount(table: HTMLElement): number {
  return within(table).getAllByRole('row').length - 1;
}

/**
 * 造一条合成任务并塞进 demo 库（照 `demo/handlers/collection.test.ts` 的先例：
 * 结构化克隆种子行，只覆盖要变的那几个字段）。
 *
 * ⚠ 默认落在**进行中那轮**（= 页面默认选中）：落在别的轮次就得先切轮次才看得见。
 */
function pushTask(overrides: Partial<CollectionTask> & { id: string }): CollectionTask {
  const task: CollectionTask = {
    ...structuredClone(SEED_COLLECTION_TASKS[0]),
    round_id: SEED_LIVE_ROUND_ID,
    ...overrides,
  };
  // 🔴 推进库的是**克隆**：demo handler 会就地改库里那一行（重跑 attempt+1、删除则移除），
  // 测试手里这份必须停在「点击之前」的样子，否则断言的分母会跟着被测代码一起漂。
  getDemoDb().collectionTasks.push(structuredClone(task));
  return task;
}

/** 任务队列里按题目文案找那一行（找不到回 `undefined`，交给调用方断言）。 */
function taskRowOf(promptText: string): HTMLElement | undefined {
  return within(cardOf('任务队列'))
    .getAllByRole('row')
    .find((entry) => entry.textContent?.includes(promptText));
}

/** 行首那个复选框（`rowSelection` 打开后每行第一格就是它）。 */
function checkboxOf(row: HTMLElement): HTMLInputElement {
  const box = row.querySelector('input[type="checkbox"]');
  expect(box, '这一行没有复选框').not.toBeNull();
  return box as HTMLInputElement;
}

/**
 * 分页器里的某个页码项（页码写在 `title` 上，`li` 自己接 click）。
 *
 * 🔴 必须**限定在任务队列这张卡里**：证据表也有自己的分页器，全局 `querySelector`
 * 会拿到两张表里先出现的那个。
 */
function pageItemOf(page: number): HTMLElement {
  const node = cardOf('任务队列').querySelector(`.ant-pagination-item-${page}`);
  expect(node, `任务队列的分页器里没有第 ${page} 页`).not.toBeNull();
  return node as HTMLElement;
}

/** 删除确认弹窗（`modal.confirm`）：照 `KeywordLibraryPage.test.tsx` 的写法取根节点。 */
async function confirmDialogOf(): Promise<HTMLElement> {
  return waitFor(() => {
    const node = document.querySelector('.ant-modal-confirm');
    expect(node, '删除确认弹窗没出现').not.toBeNull();
    return node as HTMLElement;
  });
}

beforeEach(() => {
  resetDemoDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CollectionPage · 看板与轮次', () => {
  it('默认选中最新一轮（进行中）：running 提示 + 该轮任务队列 + 该轮引擎汇总', async () => {
    renderPage();
    await waitLoaded();

    expect(screen.getByText('采集进行中，下面的数字还会继续变化。')).toBeInTheDocument();

    const liveTasks = SEED_COLLECTION_TASKS.filter((task) => task.round_id === SEED_LIVE_ROUND_ID);
    expect(dataRowCount(cardOf('任务队列'))).toBe(liveTasks.length);
    expect(
      dataRowCount(cardOf('各引擎执行情况')),
    ).toBe(SEED_ENGINE_RUNS[SEED_LIVE_ROUND_ID].length);
    // 进行中那轮只有已完成部分的证据（3 条），不是全量。
    expect(dataRowCount(cardOf('原始证据'))).toBe(
      SEED_COLLECTION_RECORDS.filter((record) => record.round_id === SEED_LIVE_ROUND_ID).length,
    );
  });

  it('有未完成轮次时给出非阻塞的待继续提示，而不是自动弹窗', async () => {
    renderPage();
    await waitLoaded();

    expect(screen.getByText('有 1 轮采集尚未完成')).toBeInTheDocument();
    expect(
      screen.getByText(
        '为避免启动时读取系统钥匙串，应用会在本机密钥可用后自动继续；也可以现在去接入。',
      ),
    ).toBeInTheDocument();
  });

  it('浏览器通道记账说明在；页面不重复演示提示', async () => {
    renderPage();
    await waitLoaded();

    expect(screen.queryByText(/演示模式/)).not.toBeInTheDocument();
    expect(
      screen.getByText('浏览器自动化通道没有 token 记账，耗时也明显高于官方 API。'),
    ).toBeInTheDocument();
  });

  it('用量看板：累计查询、硬配额进度与 4 轮明细都来自种子', async () => {
    renderPage();
    await waitLoaded();

    const usage = cardOf('用量看板');
    expect(within(usage).getByText(`累计查询: ${SEED_USAGE_BOARD.total_queries}`)).toBeInTheDocument();
    expect(within(usage).getByText('已用 1075 / 1200')).toBeInTheDocument();
    // 未超额 ⇒ 不显示那条红色告警。
    expect(SEED_USAGE_BOARD.quota_exceeded).toBe(false);
    expect(within(usage).queryByText('已超出硬配额，采集已自动暂停。')).not.toBeInTheDocument();
    expect(dataRowCount(usage)).toBe(SEED_USAGE_BOARD.rows.length);
    expect(
      within(usage).getByText('金额估算不在 MVP 范围内：这里只记查询次数与 token 用量。'),
    ).toBeInTheDocument();
  });

  it('切到第 2 轮：7 家引擎的执行汇总 + 8 条证据 + 成功率 97%', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await selectRound(user, SEED_BASELINE_ROUND_ID);

    await waitFor(() =>
      expect(dataRowCount(cardOf('各引擎执行情况'))).toBe(
        SEED_ENGINE_RUNS[SEED_BASELINE_ROUND_ID].length,
      ),
    );
    expect(dataRowCount(cardOf('原始证据'))).toBe(
      SEED_COLLECTION_RECORDS.filter((record) => record.round_id === SEED_BASELINE_ROUND_ID).length,
    );
    const round = SEED_COLLECTION_ROUNDS.find((entry) => entry.id === SEED_BASELINE_ROUND_ID)!;
    const detail = cardOf('采集轮次');
    expect(within(detail).getByText('97%')).toBeInTheDocument();
    expect(within(detail).getByText(String(round.planned_queries))).toBeInTheDocument();
    // 进行中那条提示随之消失。
    expect(
      screen.queryByText('采集进行中，下面的数字还会继续变化。'),
    ).not.toBeInTheDocument();
  });
});

describe('CollectionPage · 矩阵与筛选解耦', () => {
  it('证据表按引擎筛选后，矩阵仍统计整轮记录（不跟着筛选缩水）', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await screen.findByText('引擎 × 意图覆盖矩阵');
    const matrix = sectionOf('引擎 × 意图覆盖矩阵');
    const liveEngines = new Set(
      SEED_COLLECTION_RECORDS.filter((record) => record.round_id === SEED_LIVE_ROUND_ID).map(
        (record) => record.engine,
      ),
    );
    expect(dataRowCount(matrix)).toBe(liveEngines.size);

    const evidence = cardOf('原始证据');
    await user.click(within(evidence).getAllByRole('combobox')[0]);
    const options = (await screen.findAllByTitle('豆包')).filter((element) =>
      element.hasAttribute('aria-selected'),
    );
    expect(options).toHaveLength(1);
    await user.click(options[0]);

    await waitFor(() =>
      expect(
        SEED_COLLECTION_RECORDS.filter(
          (record) => record.round_id === SEED_LIVE_ROUND_ID && record.engine === 'doubao',
        ),
      ).toHaveLength(dataRowCount(evidence)),
    );
    // 证据表已被筛成 1 行，但矩阵仍是整轮的 3 个引擎（重新取节点，避免拿到旧引用）。
    await waitFor(() => expect(dataRowCount(sectionOf('引擎 × 意图覆盖矩阵'))).toBe(liveEngines.size));
    expect(within(sectionOf('引擎 × 意图覆盖矩阵')).getByText('Kimi')).toBeInTheDocument();
  });
});

describe('CollectionPage · 子查询错误不静默', () => {
  it('证据列表失败时在区块内出错误提示，页面标题仍在', async () => {
    const spy = vi
      .spyOn(collection, 'collectionRecordList')
      .mockRejectedValue(new IpcRequestError({ code: 'ipc/unknown_command', message: 'ipc/unknown_command', params: {} }));
    renderPage();
    await waitLoaded();

    await waitFor(() =>
      expect(
        screen.getAllByRole('alert').some((element) => element.classList.contains('ant-alert-error')),
      ).toBe(true),
    );
    expect(screen.getByRole('heading', { name: '多引擎采集' })).toBeInTheDocument();
    expect(screen.queryByText('没有符合筛选条件的证据。')).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('轮次详情失败时显示错误提示，而不是把空任务列表当成正常空态', async () => {
    const spy = vi
      .spyOn(collection, 'collectionRoundGet')
      .mockRejectedValue(new IpcRequestError({ code: 'ipc/unknown_command', message: 'ipc/unknown_command', params: {} }));
    renderPage();
    await screen.findByRole('heading', { name: '多引擎采集' });
    await screen.findByText(SEED_COLLECTION_ROUNDS[3].label);

    await waitFor(() =>
      expect(
        screen.getAllByRole('alert').some((element) => element.classList.contains('ant-alert-error')),
      ).toBe(true),
    );
    expect(screen.getByRole('heading', { name: '多引擎采集' })).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe('CollectionPage · 失败任务重跑', () => {
  it('重跑成功：提示 + 状态翻成功 + 尝试次数 +1 + 长出「看证据」入口', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    const tasks = cardOf('任务队列');
    const row = within(tasks)
      .getAllByRole('row')
      .find((entry) => entry.textContent?.includes(RETRYABLE_TASK.prompt_text));
    expect(row, '任务队列里找不到那条失败任务').toBeDefined();
    // 失败原因与尝试次数都摆在这一行上。
    expect(row!.textContent).toContain('被拦截');
    expect(row!.textContent).toContain(String(RETRYABLE_TASK.attempt));

    await user.click(within(row!).getByRole('button', { name: /重\s*跑/ }));

    expect(await screen.findByText('重跑完成，证据与解析结果已入库')).toBeInTheDocument();
    await waitFor(() => {
      const after = within(cardOf('任务队列'))
        .getAllByRole('row')
        .find((entry) => entry.textContent?.includes(RETRYABLE_TASK.prompt_text));
      expect(after!.textContent).toContain('成功');
      expect(after!.textContent).toContain(String(RETRYABLE_TASK.attempt + 1));
      expect(within(after!).getByRole('button', { name: '看证据' })).toBeInTheDocument();
      // 重跑之后不再有「重跑」按钮（状态已不是 failed）。
      expect(within(after!).queryByRole('button', { name: /重\s*跑/ })).not.toBeInTheDocument();
    });
  });

  it('🔴 重跑之后轮次的 completed/failed/成功率**不重算**（demo 不做记账口径）', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    const before = cardOf('采集轮次').textContent;
    const round = SEED_COLLECTION_ROUNDS.find((entry) => entry.id === SEED_LIVE_ROUND_ID)!;
    expect(before).toContain(String(round.completed_queries));

    const row = within(cardOf('任务队列'))
      .getAllByRole('row')
      .find((entry) => entry.textContent?.includes(RETRYABLE_TASK.prompt_text))!;
    await user.click(within(row).getByRole('button', { name: /重\s*跑/ }));
    await screen.findByText('重跑完成，证据与解析结果已入库');

    await waitFor(() => {
      const detail = cardOf('采集轮次');
      expect(detail.textContent).toContain(String(round.completed_queries));
      expect(detail.textContent).toContain(String(round.failed_queries));
      expect(detail.textContent).toContain('97%');
    });
  });
});

describe('CollectionPage · 引擎接入（需要登录时给得出入口）', () => {
  /** 种子里的元宝失败任务：第 2 轮，失败原因 `login_required`。 */
  const LOGIN_FAILED_TASK = SEED_COLLECTION_TASKS.find(
    (task) => task.id === 'demo-task-baseline-003',
  )!;

  it('轮次里有「需要登录」的失败任务：提示条给出涉及引擎，任务行带「去接入」', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await selectRound(user, SEED_BASELINE_ROUND_ID);

    // 提示条把「失败原因」翻译成「还没接入 + 补完可直接重跑」。
    expect(
      await screen.findByText(/有 1 条任务因「需要登录」失败/),
    ).toBeInTheDocument();
    expect(screen.getByText(/涉及的引擎：腾讯元宝/)).toBeInTheDocument();

    const row = within(cardOf('任务队列'))
      .getAllByRole('row')
      .find((entry) => entry.textContent?.includes(LOGIN_FAILED_TASK.prompt_text));
    expect(row, '任务队列里找不到那条登录失败任务').toBeDefined();
    expect(within(row!).getByRole('button', { name: '去接入' })).toBeInTheDocument();
    // 浏览器通道的登录失败，重跑就是「打开窗口扫码」，标签要说清楚。
    expect(within(row!).getByRole('button', { name: /登录并重跑/ })).toBeInTheDocument();
  });

  it('点任务行的「去接入」：弹窗直接展开那家引擎，并给出扫码步骤', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await selectRound(user, SEED_BASELINE_ROUND_ID);

    const row = within(cardOf('任务队列'))
      .getAllByRole('row')
      .find((entry) => entry.textContent?.includes(LOGIN_FAILED_TASK.prompt_text))!;
    await user.click(within(row).getByRole('button', { name: '去接入' }));

    const dialog = await screen.findByRole('dialog');
    // 🔴 只认弹窗标题：页头与横幅上也有同名的「引擎接入」按钮，裸 getByText 在
    // 满负载下会撞上多个节点（2026-12-12 门禁实测）。
    expect(within(dialog).getByText('引擎接入', { selector: '.ant-modal-title' })).toBeInTheDocument();
    // 焦点引擎（元宝）已展开，能看到「排一轮 → 扫码」的真实步骤。
    expect(await within(dialog).findByText(/会打开受控 Chrome 窗口/)).toBeInTheDocument();
  });

  it('给豆包补一把 Key：状态从「待配置 Key」翻成「已接入」，不用切换模型服务商', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await user.click(screen.getByRole('button', { name: /引擎接入/ }));
    const dialog = await screen.findByRole('dialog');

    // 演示库里所有钥匙串位初始都是未配置。
    const doubao = within(dialog).getByText('豆包').closest('.ant-collapse-item');
    expect(doubao, '接入弹窗里找不到豆包').not.toBeNull();
    expect(within(doubao as HTMLElement).getByText('待配置 Key')).toBeInTheDocument();

    await user.click(within(doubao as HTMLElement).getByText('豆包'));
    const input = await within(doubao as HTMLElement).findByPlaceholderText('请输入 API Key');
    await user.type(input, 'sk-demo-engine-key');
    await user.click(within(doubao as HTMLElement).getByRole('button', { name: /保存 Key/ }));

    await waitFor(() =>
      expect(within(doubao as HTMLElement).getByText('已接入')).toBeInTheDocument(),
    );
  });

  it('排一轮采集：未接入的引擎在弹窗里先提示，并能就地打开接入弹窗', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await user.click(screen.getByRole('button', { name: /排一轮采集/ }));
    const startDialog = await screen.findByRole('dialog');

    expect(
      await within(startDialog).findByText(/这些引擎尚未接入/),
    ).toBeInTheDocument();

    await user.click(within(startDialog).getByRole('button', { name: '去接入' }));

    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(2));
    expect(screen.getAllByRole('dialog').some((dialog) => dialog.textContent?.includes('引擎接入'))).toBe(
      true,
    );
  });
});

describe('CollectionPage · 排一轮采集（演示模式不真跑）', () => {
  it('提交后切到新轮次：停在「排队中」，队列与引擎汇总都是空的', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    // 带图标的按钮，可访问名会含图标自己的 aria-label ⇒ 用正则而不是全等。
    await user.click(screen.getByRole('button', { name: /排一轮采集/ }));
    const modal = await screen.findByRole('dialog');
    // 演示边界由全局细条统一说明，弹窗里不再重复。
    expect(within(modal).queryByText(/演示模式/)).not.toBeInTheDocument();
    expect(within(modal).getByPlaceholderText('留空则沿用品库名')).toBeInTheDocument();

    await user.click(within(modal).getByRole('button', { name: /排\s*队/ }));

    expect(await screen.findByText(/已排队：/)).toBeInTheDocument();
    await screen.findByText('已排队，等待执行。');
    // 🔴 demo 只排队不执行：两个空状态都在。
    expect(screen.getByText('这一轮还没有任务。')).toBeInTheDocument();
    expect(screen.getByText('这一轮还没有引擎执行记录。')).toBeInTheDocument();
    // 计划查询 = 题目数 × 引擎数（默认全选 7 家），完成与失败都是 0。
    const detail = cardOf('采集轮次');
    expect(within(detail).getByText('0%')).toBeInTheDocument();
    expect(detail.textContent).toContain('排队中');
  });
});

describe('CollectionPage · 证据下钻', () => {
  it('从任务行打开抽屉：回答全文 + 引用链接 + 🔴 截图恒为空状态', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();
    await selectRound(user, SEED_BASELINE_ROUND_ID);

    await waitFor(() =>
      expect(dataRowCount(cardOf('各引擎执行情况'))).toBe(
        SEED_ENGINE_RUNS[SEED_BASELINE_ROUND_ID].length,
      ),
    );
    const row = within(cardOf('任务队列'))
      .getAllByRole('row')
      .find((entry) => entry.textContent?.includes(TASK_WITH_RECORD.prompt_text))!;
    await user.click(within(row).getByRole('button', { name: '看证据' }));

    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('证据详情')).toBeInTheDocument();
    expect(within(drawer).getByText(TASK_WITH_RECORD.prompt_text)).toBeInTheDocument();
    expect(within(drawer).getByRole('heading', { name: '回答全文' })).toBeInTheDocument();
    // 「引用链接」既是小节标题又是表头 ⇒ 按 heading 取，避免多重命中。
    expect(within(drawer).getByRole('heading', { name: '引用链接' })).toBeInTheDocument();
    // 🔴 demo 不抓网页也不截图 ⇒ 这一格永远是那句说明，编一个路径就是假证据。
    expect(
      within(drawer).getByText('这条记录没有截图。'),
    ).toBeInTheDocument();
  });
});

describe('CollectionPage · 任务队列分页', () => {
  /** 进行中那轮的种子任务数（8 条）：分页断言都以它为基数，不写死总数。 */
  const LIVE_SEED_COUNT = SEED_COLLECTION_TASKS.filter(
    (task) => task.round_id === SEED_LIVE_ROUND_ID,
  ).length;
  const EXTRA = 25;

  const PAGE_SIZE = 20;
  /** 第二页第一条合成任务的序号（第一页被 8 条种子占掉 8 格）。 */
  const FIRST_ON_PAGE_2 = PAGE_SIZE - LIVE_SEED_COUNT;

  it('超过一页时按 20 条分页：第一页 20 行、第 2 页是剩下的 13 行', async () => {
    const user = userEvent.setup();
    // id 补零：`tasksOf` 按 `queued_at` 再按 id 排，不补零时 `…-10` 会排在 `…-2` 前面。
    for (let index = 0; index < EXTRA; index += 1) {
      pushTask({
        id: `demo-task-page-${String(index).padStart(2, '0')}`,
        prompt_text: `分页走查题目 ${index}`,
        queued_at: '2026-09-28T01:40:00Z',
      });
    }
    renderPage();
    await waitLoaded();

    const total = LIVE_SEED_COUNT + EXTRA;
    expect(total).toBeGreaterThan(PAGE_SIZE);
    // 第一页只放 20 条（不是把 33 条全铺出来）。
    expect(dataRowCount(cardOf('任务队列'))).toBe(PAGE_SIZE);
    // 「每页条数」选择器在（`showSizeChanger`）；它的文案由 ConfigProvider 的 antd locale 给，
    // 组件里没有自拼任何分页文案。
    expect(
      cardOf('任务队列').querySelector('.ant-pagination-options-size-changer'),
      '分页器里没有每页条数选择器',
    ).not.toBeNull();

    await user.click(pageItemOf(2));

    await waitFor(() =>
      expect(dataRowCount(cardOf('任务队列'))).toBe(total - PAGE_SIZE),
    );
    // 翻页是**换掉**表格里的行：第一页的题目不在了，第二页的题目上来了。
    expect(screen.queryByText('分页走查题目 0')).not.toBeInTheDocument();
    expect(screen.getByText(`分页走查题目 ${FIRST_ON_PAGE_2}`)).toBeInTheDocument();
    expect(
      screen.getByText(`分页走查题目 ${EXTRA - 1}`),
      '最后一条合成任务应该在第 2 页上',
    ).toBeInTheDocument();
  });
});

describe('CollectionPage · 任务队列批量删除', () => {
  /** 进行中那轮里两条终态失败任务（`blocked` / `transport`）。 */
  const DELETABLE = SEED_COLLECTION_TASKS.filter(
    (task) => task.round_id === SEED_LIVE_ROUND_ID && task.status === 'failed',
  );
  const LIVE_SEED_COUNT = SEED_COLLECTION_TASKS.filter(
    (task) => task.round_id === SEED_LIVE_ROUND_ID,
  ).length;

  it('没勾选时按钮禁用；勾两条失败任务 → 确认 → 成功提示 + 两行从队列消失', async () => {
    const user = userEvent.setup();
    expect(DELETABLE).toHaveLength(2);
    renderPage();
    await waitLoaded();

    const before = cardOf('任务队列');
    expect(within(before).getByRole('button', { name: '删除所选（0）' })).toBeDisabled();

    for (const task of DELETABLE) {
      const row = taskRowOf(task.prompt_text);
      expect(row, `队列里找不到「${task.prompt_text}」`).toBeDefined();
      await user.click(checkboxOf(row as HTMLElement));
    }

    const armed = within(cardOf('任务队列')).getByRole('button', { name: '删除所选（2）' });
    expect(armed).toBeEnabled();
    await user.click(armed);

    const dialog = await confirmDialogOf();
    // antd 的 confirm 把标题渲染多份（`.ant-modal-title` / `.ant-modal-confirm-title`）⇒ 用 all。
    expect((await within(dialog).findAllByText('删除所选任务')).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/将删除 2 条任务，操作不可恢复/)).toBeInTheDocument();

    // antd 给「两个汉字」的按钮插一个空格（可访问名成了 `删 除`）⇒ 只能按正则取。
    await user.click(within(dialog).getByRole('button', { name: /删\s*除/ }));

    expect(await screen.findByText('已删除 2 条任务')).toBeInTheDocument();
    await waitFor(() => {
      const after = cardOf('任务队列');
      expect(dataRowCount(after)).toBe(LIVE_SEED_COUNT - DELETABLE.length);
      for (const task of DELETABLE) {
        expect(within(after).queryByText(task.prompt_text)).toBeNull();
      }
    });
  });

  it('排队中 / 进行中的行勾不动（后端也会以 state/conflict 拒删）', async () => {
    renderPage();
    await waitLoaded();

    const queued = SEED_COLLECTION_TASKS.find((task) => task.id === 'demo-task-live-006')!;
    const running = SEED_COLLECTION_TASKS.find((task) => task.id === 'demo-task-live-002')!;
    expect(checkboxOf(taskRowOf(queued.prompt_text)!)).toBeDisabled();
    expect(checkboxOf(taskRowOf(running.prompt_text)!)).toBeDisabled();
    // 对照：终态那两行是可勾的（否则上面两条 disabled 断言就是永真）。
    expect(checkboxOf(taskRowOf(DELETABLE[0].prompt_text)!)).toBeEnabled();
  });

  it('切换轮次会清空已选（不把上一轮的 id 带过去删）', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();

    await user.click(checkboxOf(taskRowOf(DELETABLE[0].prompt_text)!));
    expect(
      within(cardOf('任务队列')).getByRole('button', { name: '删除所选（1）' }),
    ).toBeEnabled();

    await selectRound(user, SEED_BASELINE_ROUND_ID);

    await waitFor(() =>
      expect(
        within(cardOf('任务队列')).getByRole('button', { name: '删除所选（0）' }),
      ).toBeDisabled(),
    );
  });
});

describe('CollectionPage · 重跑提示诚实化', () => {
  /**
   * 造一条「deepseek + 需要登录」的失败任务：种子里 `login_required` 只有元宝（浏览器通道），
   * 走不到 demo 后端的接入预检那一支。合成 id **不在** `SEED_RETRY_OUTCOMES` 里 ⇒
   * 配好 Key 之后重跑会落到 `state/conflict`，所以这里只测「仍失败」这一支。
   */
  function pushLoginFailedTask(): CollectionTask {
    return pushTask({
      id: 'demo-task-retry-no-key',
      engine: 'deepseek',
      channel: 'official_api',
      status: 'failed',
      failure_reason: 'login_required',
      attempt: 1,
      record_id: null,
      prompt_text: '还没配 Key 的那条重跑走查',
    });
  }

  it('Key 没配好就重跑：提示「仍为失败 + 原因」，行还是失败且 attempt+1', async () => {
    const user = userEvent.setup();
    const task = pushLoginFailedTask();
    // 前置条件：demo 库里 deep_seek 初始未配置（否则走的是另一支）。
    expect(
      getDemoDb().secrets.find((row) => row.provider === 'deep_seek')?.configured,
    ).toBe(false);
    renderPage();
    await waitLoaded();

    const row = taskRowOf(task.prompt_text);
    expect(row, '队列里找不到那条合成任务').toBeDefined();
    await user.click(within(row as HTMLElement).getByRole('button', { name: /重\s*跑/ }));

    // 🔴 报障一：不能再无条件报「重跑完成」。
    expect(
      await screen.findByText('重跑结束，但任务仍为失败：需要登录'),
    ).toBeInTheDocument();
    expect(screen.queryByText('重跑完成，证据与解析结果已入库')).not.toBeInTheDocument();

    await waitFor(() => {
      const after = taskRowOf(task.prompt_text);
      expect(after, '重跑之后那一行不见了').toBeDefined();
      // 列序（rowSelection 之后）：[复选框, 题目, 意图, 引擎, 状态, 尝试次数, 操作]
      const cells = within(after as HTMLElement).getAllByRole('cell');
      expect(cells[4].textContent).toContain('失败');
      expect(cells[4].textContent).toContain('需要登录');
      expect(cells[5].textContent).toBe(String(task.attempt + 1));
      // 还是 failed ⇒ 「重跑」按钮仍在，用户可以配好 Key 再试。
      expect(
        within(after as HTMLElement).getByRole('button', { name: /重\s*跑/ }),
      ).toBeInTheDocument();
    });
  });
});

describe('CollectionPage · 登录失败横幅随接入状态收敛', () => {
  function pushLoginFailedTask(): CollectionTask {
    return pushTask({
      id: 'demo-task-banner-no-key',
      engine: 'deepseek',
      channel: 'official_api',
      status: 'failed',
      failure_reason: 'login_required',
      attempt: 1,
      record_id: null,
      prompt_text: '横幅收敛走查的那条任务',
    });
  }

  it('🔴 未配 Key 时横幅在；配好 deep_seek 后横幅消失，任务行仍标「需要登录」', async () => {
    const task = pushLoginFailedTask();
    const first = renderPage();
    await waitLoaded();

    // 进行中那轮种子里没有 login_required（元宝那条在第 2 轮）⇒ 这里的「1 条」就是合成那条。
    expect(await screen.findByText(/有 1 条任务因「需要登录」失败/)).toBeInTheDocument();
    expect(screen.getByText('涉及的引擎：DeepSeek')).toBeInTheDocument();

    // 等价于用户在接入弹窗里补完 Key（`secret_set` 之后 demo 库的 configured 翻 true）。
    const secret = getDemoDb().secrets.find((row) => row.provider === 'deep_seek');
    expect(secret, 'demo 库里没有 deep_seek 这个钥匙串位').toBeDefined();
    secret!.configured = true;

    // 这里直接改库，绕过了真实路径的缓存失效，所以要重新挂载才会重查钥匙串。
    // 真实使用里不需要重挂载：用户在「引擎接入」弹窗里保存 Key 走的是 `SecretStatus.tsx`，
    // 它 `invalidateQueries(['secret-status', provider])` —— 与 `useEngineAccessStatus`
    // **同一个查询键**；而横幅存在时这个查询已有活跃观察者 ⇒ 存完 Key 立刻重取、横幅当场收起。
    first.unmount();
    renderPage();
    await waitLoaded();

    expect(screen.queryByText(/有 1 条任务因「需要登录」失败/)).not.toBeInTheDocument();
    // 收敛的是「接入状态」，不是把失败藏起来：任务行照旧显示失败原因。
    expect(taskRowOf(task.prompt_text)!.textContent).toContain('需要登录');
  });

  it('元宝是浏览器通道：配 Key 也校不出登录态，横幅保留到重跑成功', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitLoaded();
    await selectRound(user, SEED_BASELINE_ROUND_ID);

    expect(await screen.findByText(/有 1 条任务因「需要登录」失败/)).toBeInTheDocument();
    expect(screen.getByText('涉及的引擎：腾讯元宝')).toBeInTheDocument();
  });
});

describe('CollectionPage · 钥匙串读取失败 ≠ 需要登录（2026-12-12 报障）', () => {
  /** 第 3 轮（行动后复测）里造一条 deepseek 钥匙串故障；该轮没有别的 login_required 失败。 */
  function pushKeychainFailedTask(
    reason: NonNullable<CollectionTask['failure_reason']> = 'keychain_unavailable',
  ): void {
    getDemoDb().collectionTasks.push({
      ...structuredClone(SEED_COLLECTION_TASKS[0]),
      id: `demo-task-keychain-${reason}`,
      round_id: SEED_RETEST_ROUND_ID,
      engine: 'deepseek',
      status: 'failed',
      failure_reason: reason,
      attempt: 2,
      record_id: null,
    });
  }

  /** 复测轮不是最新轮：用既有的 `selectRound` 切过去（页上不止一个 combobox）。 */
  async function openRetestRound(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await waitLoaded();
    await selectRound(user, SEED_RETEST_ROUND_ID);
  }

  it('任务行写「钥匙串读取失败」并带「去接入」；汇总横幅用钥匙串口径、不串到「需要登录」', async () => {
    pushKeychainFailedTask();
    const user = userEvent.setup();
    renderPage();
    await openRetestRound(user);

    // 横幅：钥匙串口径在、需要登录口径不在（该轮没有 login_required 失败）。
    expect(await screen.findByText(/有 1 条任务因「钥匙串读取失败」失败/)).toBeInTheDocument();
    expect(screen.queryByText(/因「需要登录」失败/)).not.toBeInTheDocument();
    expect(screen.getByText(/涉及的引擎：DeepSeek/)).toBeInTheDocument();

    // 行内：原因文案 + 「去接入」入口（弹窗里有钥匙串错误的重存面板）。
    const card = cardOf('任务队列');
    expect(within(card).getByText('钥匙串读取失败')).toBeInTheDocument();
    // 🔴 点「这一行」的入口，不点整张卡片：卡片里可能同时挂着横幅 / 其他行的同名按钮。
    const row = taskRowOf(SEED_COLLECTION_TASKS[0].prompt_text);
    expect(row, '钥匙串失败的那一行没渲染出来').toBeDefined();
    await user.click(within(row as HTMLElement).getByRole('button', { name: '去接入' }));
    // 断言弹窗本体（intro 文案只在弹窗里）：页头与横幅上也有「引擎接入」按钮文本。
    expect(await screen.findByText(/采集前先完成各引擎的接入/)).toBeInTheDocument();
  });

  it('细分原因（读取超时）同样聚合进横幅、行内带专属文案与「去接入」入口', async () => {
    pushKeychainFailedTask('keychain_timeout');
    const user = userEvent.setup();
    renderPage();
    await openRetestRound(user);

    expect(await screen.findByText(/有 1 条任务因「钥匙串读取失败」失败/)).toBeInTheDocument();
    const row = taskRowOf(SEED_COLLECTION_TASKS[0].prompt_text);
    expect(row, '钥匙串失败的那一行没渲染出来').toBeDefined();
    // 行内用细分文案，不是笼统的「钥匙串读取失败」——用户才知道是授权框超时、可以重跑。
    expect(within(row as HTMLElement).getByText('钥匙串读取超时')).toBeInTheDocument();
    await user.click(within(row as HTMLElement).getByRole('button', { name: '去接入' }));
    expect(await screen.findByText(/采集前先完成各引擎的接入/)).toBeInTheDocument();
  });

  it('🔴 引擎「已接入」也不收起钥匙串横幅：修法是重存 Key / 重启，不是补配置', async () => {
    pushKeychainFailedTask();
    const secret = getDemoDb().secrets.find((row) => row.provider === 'deep_seek');
    expect(secret).toBeDefined();
    if (secret) secret.configured = true;

    const user = userEvent.setup();
    renderPage();
    await openRetestRound(user);

    // 与「需要登录」横幅相反：ready 不收钥匙串横幅（收掉等于谎报「读得到 Key」）。
    expect(await screen.findByText(/有 1 条任务因「钥匙串读取失败」失败/)).toBeInTheDocument();
  });
});
