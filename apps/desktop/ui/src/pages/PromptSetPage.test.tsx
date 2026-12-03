import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import PromptSetPage from './PromptSetPage';
import { mockInvoke } from '../test/invoke-mock';
import { renderAtRoute } from '../test/render';
import { PROJECT_ID, SET_ID, makePromptItem, makePromptSet } from '../test/fixtures';
import type { Industry, PromptDraft, PromptItem, PromptSet, SampleSizeGrade } from '../api/types';
import { INTENT_VALUES } from '../api/types';
import zhCN from '../i18n/locales/zh-CN';

const ROUTE = `/projects/${PROJECT_ID}/prompts`;

/**
 * user-event 只填 `key`，不填 `keyCode`/`which`，而 antd 标签选择器（rc-select）
 * 的 tags 模式靠 `which === 13` 判定「回车提交新标签」。真实浏览器两者都有。
 */
function pressEnter(element: HTMLElement) {
  fireEvent.keyDown(element, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 });
}

/**
 * 建模后端 `IntentCategory::label_zh()` 填的默认分组名（`crates/geo-domain/src/prompt.rs`
 * 在 `PromptItem` 构造时写进 `group_name`；`prompt_service.rs` 与 `csv_io.rs` 同样拿它兜底）。
 *
 * ⚠ 刻意写成**中文字面量**而不是查词典：`group_name` 是**落库 + CSV 往返的数据**，不是 UI 标签
 * （Park，见 `task-9b-brief.md` §A-5 / §B-7）。查词典会让这个 mock 假装线路上传的是英文。
 * 本文件的 `prompt_item_add` 只会收到 `intent: 'category_awareness'`（表单默认值），故取它的 zh 标签。
 */
const BACKEND_DEFAULT_GROUP_NAME = '品类认知';

const CSV = [
  'text,intent,weight,group_name,tags,source,repeat_count',
  '宏宇泵业和南方泵业哪个好？,brand_comparison,5,品牌对比,,template,1',
].join('\n');

/** 混合意图的题库：60 条品类认知 + 2 条品牌对比，共 62 条（sufficient）。 */
function mixedItems(): PromptItem[] {
  const awareness = Array.from({ length: 60 }, (_, i) => makePromptItem(i));
  const comparison = [
    makePromptItem(60, {
      id: 'item-cmp-1',
      text: '宏宇泵业和南方泵业哪个更靠谱？',
      intent: 'brand_comparison',
      group_name: '品牌对比',
      weight: 5,
      competitor_ids: ['comp-1'],
    }),
    makePromptItem(61, {
      id: 'item-cmp-2',
      text: '凯泉泵业与宏宇泵业的离心泵怎么选？',
      intent: 'brand_comparison',
      group_name: '品牌对比',
      weight: 4,
      competitor_ids: ['comp-2'],
    }),
  ];
  return [...awareness, ...comparison];
}

/**
 * 有状态的假后端：条目增删改都会改动后续 `prompt_set_get` 的返回值。
 *
 * 必须这样，否则页面刷新缓存时会把用户刚改的值又变回旧值——那既测不出真实
 * 行为，还会让 antd 的数字输入框在失焦时把旧值再提交一次（重复调用 IPC）。
 */
function stub(
  grade: SampleSizeGrade = 'sufficient',
  itemsOverride?: PromptItem[],
  notes?: string | null,
  industry: Industry = 'b2b_manufacturing',
) {
  let items = itemsOverride ?? (grade === 'sufficient' ? mixedItems() : mixedItems().slice(0, 45));
  // `notes` 默认**不传**（保持 fixture 的 `null`），只有 notes 那组用例才局部覆写。
  // 这样既不必改 `src/test/fixtures.ts`（它被十几个用例共用），也不会让存量用例的行为漂移。
  const snapshot = () =>
    makePromptSet({
      items,
      sample_size_grade: grade,
      ...(notes === undefined ? {} : { notes }),
    });

  mockInvoke.stubAlways('prompt_set_list', () => {
    const set = snapshot();
    return [
      {
        id: SET_ID,
        project_id: PROJECT_ID,
        version: set.version,
        label: set.label,
        item_count: set.items.length,
        content_hash: set.content_hash,
        sample_size_grade: grade,
        created_at: set.created_at,
        notes: set.notes,
      },
    ];
  });
  mockInvoke.stubAlways('prompt_set_get', () => snapshot());
  mockInvoke.stubAlways('prompt_set_export_csv', () => CSV);
  mockInvoke.stubAlways('prompt_item_update', (args) => {
    const updated = args.item as PromptItem;
    items = items.map((item) => (item.id === updated.id ? { ...item, ...updated } : item));
    return updated;
  });
  mockInvoke.stubAlways('prompt_item_add', (args) => {
    const drafts = args.items as PromptDraft[];
    const added = drafts.map((draft, index) =>
      makePromptItem(items.length + index, {
        id: `item-added-${index}`,
        text: draft.text,
        intent: draft.intent,
        weight: draft.weight ?? 3,
        group_name: draft.group_name ?? BACKEND_DEFAULT_GROUP_NAME,
        source: 'manual',
        repeat_count: draft.repeat_count ?? 1,
      }),
    );
    items = [...items, ...added];
    return snapshot();
  });
  mockInvoke.stubAlways('prompt_item_delete', (args) => {
    const ids = args.ids as string[];
    items = items
      .filter((item) => !ids.includes(item.id))
      .map((item, position) => ({ ...item, position }));
    return snapshot();
  });
  mockInvoke.stubAlways('prompt_set_generate', () => snapshot());
  mockInvoke.stubAlways('prompt_set_dedupe', () => ({
    kept: items,
    removed: [],
    duplicate_pairs: 0,
  }));
  mockInvoke.stubAlways('project_get', () => ({
    project: { id: PROJECT_ID, industry, industry_label: null },
    entity_card: null,
    competitors: [],
    assets: [],
    prompt_set_count: 1,
  }));
  return snapshot();
}

function renderPage() {
  return renderAtRoute(<PromptSetPage />, '/projects/:id/prompts', ROUTE);
}

describe('PromptSetPage', () => {
  beforeEach(() => mockInvoke.reset());

  it('多个题库时可以选择版本；默认最新，切换后加载对应条目', async () => {
    const user = userEvent.setup();
    const baseline = makePromptSet({
      id: 'set-baseline',
      label: 'Baseline',
      items: mixedItems().slice(0, 5),
      sample_size_grade: 'insufficient',
      created_at: '2026-09-15T02:00:00Z',
    });
    const latest = makePromptSet({
      id: SET_ID,
      label: 'Latest',
      items: mixedItems(),
      sample_size_grade: 'sufficient',
      created_at: '2026-09-17T02:00:00Z',
    });
    const summary = (set: PromptSet) => ({
      id: set.id,
      project_id: set.project_id,
      version: set.version,
      label: set.label,
      item_count: set.items.length,
      content_hash: set.content_hash,
      sample_size_grade: set.sample_size_grade,
      created_at: set.created_at,
      notes: set.notes,
    });

    mockInvoke.reset();
    mockInvoke.stubAlways('prompt_set_list', () => [summary(latest), summary(baseline)]);
    mockInvoke.stubAlways('prompt_set_get', (args) =>
      args.id === baseline.id ? baseline : latest,
    );
    mockInvoke.stubAlways('project_get', () => ({
      project: { id: PROJECT_ID, industry: 'b2b_manufacturing' },
      entity_card: null,
      competitors: [],
      assets: [],
      prompt_set_count: 2,
    }));
    renderPage();

    expect((await screen.findAllByText(/Latest/, undefined, { timeout: 3000 })).length).toBeGreaterThan(0);

    // 先在 Latest 勾一条；切换题库后这条选择必须失效，否则批量删除会带着旧 id 打新题库。
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));
    const filteredRow = (await screen.findByText('宏宇泵业和南方泵业哪个更靠谱？')).closest(
      'tr',
    ) as HTMLElement;
    await user.click(within(filteredRow).getByRole('checkbox'));
    expect(await screen.findByRole('button', { name: /删除选中（1）/ })).toBeEnabled();

    const select = screen.getByRole('combobox', { name: zhCN.prompt.promptSet.selectAria });
    await user.click(select);
    await user.click(await screen.findByText(/Baseline \(v1 · 5\)/, undefined, { timeout: 3000 }));

    expect(await screen.findByText('共 5 条')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /删除选中/ })).toBeDisabled();
  });

  it('没有题库时 CSV 导出/导入置灰：不能拿空 setId 去打 prompt_set/not_found', async () => {
    mockInvoke.reset();
    mockInvoke.stubAlways('prompt_set_list', () => []);
    mockInvoke.stubAlways('project_get', () => ({
      project: { id: PROJECT_ID, industry: 'b2b_manufacturing' },
      entity_card: null,
      competitors: [],
      assets: [],
      prompt_set_count: 0,
    }));

    renderPage();

    expect(await screen.findByText(/还没有题库/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /导出 CSV/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /导入 CSV/ })).toBeDisabled();
  });

  it('grade=directional 时渲染「样本不足，仅供方向性参考」', async () => {
    stub('directional');
    renderPage();

    expect(
      await screen.findByText(/样本不足，仅供方向性参考：当前 prompt 数低于 60 条/),
    ).toBeInTheDocument();
  });

  it('grade=sufficient 时不渲染样本不足提示', async () => {
    stub('sufficient');
    renderPage();

    expect(await screen.findByText('第 1 版题库')).toBeInTheDocument();
    expect(screen.queryByText(/仅供方向性参考/)).not.toBeInTheDocument();
  });

  it('按意图筛选后只剩品牌对比条目', async () => {
    stub('sufficient');
    renderPage();
    await screen.findByText('第 1 版题库');

    // antd 按钮式 Radio 的真实 input 被 pointer-events:none 遮住，用 fireEvent 触发
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));

    const table = await screen.findByRole('table');
    await waitFor(() => {
      expect(within(table).getAllByRole('row')).toHaveLength(3); // 表头 + 2 条
    });
    expect(within(table).getByText('宏宇泵业和南方泵业哪个更靠谱？')).toBeInTheDocument();
  });

  it('调整 weight 调用 prompt_item_update', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');
    // antd 按钮式 Radio 的真实 input 被 pointer-events:none 遮住，用 fireEvent 触发
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));

    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));

    // 第一条品牌对比 prompt 原权重为 5，改成 2 才会触发提交
    const spinbutton = within(table).getAllByRole('spinbutton')[0];
    await user.clear(spinbutton);
    await user.type(spinbutton, '2');
    await user.tab();

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_update')).toHaveLength(1));
    const sent = mockInvoke.lastArgsOf('prompt_item_update')!.item as PromptItem;
    expect(sent.weight).toBe(2);
    expect(sent.id).toBe('item-cmp-1');
  });

  it('按分组筛选只留下该分组的条目', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('combobox', { name: '按分组筛选' }));
    // antd 的可见选项没有 role（role=option 是 rc-select 的无障碍镜像），按 title 点
    await user.click(await screen.findByTitle('品牌对比'));

    const table = screen.getByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    expect(within(table).getByText('凯泉泵业与宏宇泵业的离心泵怎么选？')).toBeInTheDocument();
  });

  it('按来源筛选只留下人工条目', async () => {
    const items = mixedItems();
    items[0] = { ...items[0], source: 'manual' };
    items[60] = { ...items[60], source: 'manual' };
    stub('sufficient', items);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('combobox', { name: '按来源筛选' }));
    await user.click(await screen.findByTitle('人工'));

    const table = screen.getByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    expect(within(table).queryByText('宏宇泵业的离心泵质量怎么样？编号 1')).not.toBeInTheDocument();
  });

  it('调整采样次数走 prompt_item_update 并带上 repeat_count', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));

    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    const repeat = within(table).getAllByRole('spinbutton', { name: /^采样次数/ })[0];
    await user.clear(repeat);
    await user.type(repeat, '3');
    await user.tab();

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_update')).toHaveLength(1));
    const sent = mockInvoke.lastArgsOf('prompt_item_update')!.item as PromptItem;
    expect(sent.id).toBe('item-cmp-1');
    expect(sent.repeat_count).toBe(3);
  });

  it('新增 prompt 走 prompt_item_add，来源由后端定为人工', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('button', { name: /新增 prompt/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Prompt 文本/), '宏宇泵业的消防泵能过验收吗');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_add')).toHaveLength(1));
    const args = mockInvoke.lastArgsOf('prompt_item_add')!;
    expect(args.set_id).toBe(SET_ID);
    const drafts = args.items as PromptDraft[];
    expect(drafts).toHaveLength(1);
    expect(drafts[0].text).toBe('宏宇泵业的消防泵能过验收吗');
    expect(drafts[0].intent).toBe('category_awareness');
    expect(await screen.findByText(/已新增 1 条/)).toBeInTheDocument();
  });

  it('编辑文本走 prompt_item_update 并保留条目 id', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));
    await screen.findByText('宏宇泵业和南方泵业哪个更靠谱？');

    const row = screen.getByText('宏宇泵业和南方泵业哪个更靠谱？').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /编\s*辑/ }));
    const dialog = await screen.findByRole('dialog');
    const textarea = within(dialog).getByLabelText(/Prompt 文本/);
    await user.clear(textarea);
    await user.type(textarea, '宏宇泵业和南方泵业的售后谁响应更快');
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_update')).toHaveLength(1));
    const sent = mockInvoke.lastArgsOf('prompt_item_update')!.item as PromptItem;
    expect(sent.id).toBe('item-cmp-1');
    expect(sent.text).toBe('宏宇泵业和南方泵业的售后谁响应更快');
    expect(await screen.findByText(/已更新/)).toBeInTheDocument();
  });

  it('编辑时可以改标签，随条目一起提交并在表格里显示', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));
    await screen.findByText('宏宇泵业和南方泵业哪个更靠谱？');

    const row = screen.getByText('宏宇泵业和南方泵业哪个更靠谱？').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /编\s*辑/ }));
    const dialog = await screen.findByRole('dialog');
    const tagsInput = within(dialog).getByLabelText('标签');
    await user.type(tagsInput, '核心词');
    pressEnter(tagsInput);
    await user.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_update')).toHaveLength(1));
    const sent = mockInvoke.lastArgsOf('prompt_item_update')!.item as PromptItem;
    expect(sent.id).toBe('item-cmp-1');
    expect(sent.tags).toContain('核心词');

    const table = screen.getByRole('table');
    expect(await within(table).findByText('核心词')).toBeInTheDocument();
  });

  it('勾选多条后一次删除，并把返回快照写回缓存', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');
    // 先筛到 2 条：整页 20 行在 jsdom 下渲染很慢，行为完全等价
    fireEvent.click(screen.getByRole('radio', { name: '品牌对比' }));
    await screen.findByText('宏宇泵业和南方泵业哪个更靠谱？');

    // 页面上还有生成面板的意图勾选框，必须把范围收进表格
    const table = screen.getByRole('table');
    const boxes = within(table).getAllByRole('checkbox');
    await user.click(boxes[1]);
    await user.click(boxes[2]);
    await user.click(screen.getByRole('button', { name: /删除选中（2）/ }));
    await user.click(await screen.findByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_delete')).toHaveLength(1));
    const args = mockInvoke.lastArgsOf('prompt_item_delete')!;
    expect(args.set_id).toBe(SET_ID);
    expect(args.ids).toEqual(['item-cmp-1', 'item-cmp-2']);
    expect(await screen.findByText(/已删除 2 条/)).toBeInTheDocument();
  });

  it('单条删除也要二次确认', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    const row = screen.getByText('宏宇泵业的离心泵质量怎么样？编号 0').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: /删\s*除/ }));
    expect(mockInvoke.callsOf('prompt_item_delete')).toHaveLength(0);

    await user.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(mockInvoke.callsOf('prompt_item_delete')).toHaveLength(1));
    expect(mockInvoke.lastArgsOf('prompt_item_delete')!.ids).toEqual(['item-0']);
  });

  it('导出 CSV 拿到含表头的字符串', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('button', { name: /导出 CSV/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_set_export_csv')).toHaveLength(1));
    expect(await screen.findByDisplayValue(/text,intent,weight/)).toBeInTheDocument();
    expect(screen.getByText(/共 2 行/)).toBeInTheDocument();
  });

  it('导出预览点「下载文件」走系统对话框命令', async () => {
    stub('sufficient');
    mockInvoke.stubAlways('export_write_file', () => '/tmp/prompt-set-1-prompts.csv');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('button', { name: /导出 CSV/ }));
    await screen.findByDisplayValue(/text,intent,weight/);
    await user.click(screen.getByRole('button', { name: /下载文件/ }));

    await waitFor(() => expect(mockInvoke.callsOf('export_write_file')).toHaveLength(1));
    const args = mockInvoke.lastArgsOf('export_write_file')!;
    expect(args.with_bom).toBe(true);
    expect(String(args.default_name)).toMatch(/-prompts\.csv$/);
    expect(String(args.content)).toContain('text,intent,weight');
    expect(await screen.findByText(/CSV 已导出/)).toBeInTheDocument();
  });

  it('点击生成题库展示进度并在完成后刷新条数', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('button', { name: /生成题库/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_set_generate')).toHaveLength(1));
    const options = mockInvoke.lastArgsOf('prompt_set_generate')!.options as Record<string, unknown>;
    expect(options.target_count).toBe(80);
    expect(options.repeat_count).toBe(1);
    expect(options.intents).toEqual([...INTENT_VALUES]);
    // 2026-11-20：行业不再是生成参数，必须由项目档案决定；前端再传就可能覆盖错行业。
    expect(options).not.toHaveProperty('industry');
    expect(await screen.findByText(/hash-abc123/)).toBeInTheDocument();
  });

  it('行业自动跟随项目档案，不再渲染行业模板选项', async () => {
    stub('sufficient', undefined, undefined, 'local_service');
    renderPage();

    expect(await screen.findByText(/行业：本地生活与专业服务/)).toBeInTheDocument();
    expect(screen.queryByText('行业模板')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('radio', { name: 'B2B 制造与工业品' }),
    ).not.toBeInTheDocument();
  });

  it('去重后展示重复对数量', async () => {
    stub('sufficient');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('button', { name: /去重检查/ }));

    await waitFor(() => expect(mockInvoke.callsOf('prompt_set_dedupe')).toHaveLength(1));
    expect(await screen.findByText(/重复对：0/)).toBeInTheDocument();
  });
  /**
   * 裁定 B-2：页面级冒烟（静态 chrome）。
   *
   * ⚠ 断言**精确点名**页面自己的文案，刻意不写「整页无 CJK」：意图筛选按钮与来源下拉的标签
   * 查词典（`prompt.intents.<id>` / `prompt.sources.<id>`，哨兵在 `src/i18n/enum-label.test.tsx`），
   * en locale 下它们是英文；但表格里 `group_name` 那一列仍是中文——那是**落库数据**
   * （后端拿 `IntentCategory::label_zh()` 填的），不是标签，前端渲染期翻译会破坏 CSV 往返保真，
   * 已 Park（`task-9b-brief.md` §A-5 / §B-7）。「整页无 CJK」这类判据因此归 Task 15。
   */
  it('B-2 · 页面骨架文案在 en-US 下渲染成英文', async () => {
    stub('sufficient');
    renderAtRoute(<PromptSetPage />, '/projects/:id/prompts', ROUTE, 'en-US');

    // 先等 `prompt_set_get` 落地：标题与 GeneratePanel 在 loading 期间就渲染了，
    // 版本摘要那一排只在 `promptSet !== null` 之后才有。
    expect(await screen.findByText('Version 1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Prompt Library' })).toBeInTheDocument();
    expect(screen.getByText('62 items')).toBeInTheDocument();
    expect(screen.getByText('Content hash hash-abc123')).toBeInTheDocument();
    expect(screen.getByText('Metric spec geo-metrics-v1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Check duplicates/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add prompt/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by group' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by source' })).toBeInTheDocument();
    expect(screen.getByText('Showing 62 of 62')).toBeInTheDocument();
    expect(screen.getByText('All (62)')).toBeInTheDocument();
  });

  it('B-2 对照 · 同一批断言在 zh-CN 下渲染成中文', async () => {
    stub('sufficient');
    renderPage();

    expect(await screen.findByText('第 1 版')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Prompt 题库' })).toBeInTheDocument();
    expect(screen.getByText('共 62 条')).toBeInTheDocument();
    expect(screen.getByText('内容哈希 hash-abc123')).toBeInTheDocument();
    expect(screen.getByText('口径 geo-metrics-v1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /去重检查/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /新增 prompt/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '按分组筛选' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '按来源筛选' })).toBeInTheDocument();
    expect(screen.getByText('筛出 62 / 62 条')).toBeInTheDocument();
    expect(screen.getByText('全部（62）')).toBeInTheDocument();
  });
});

/**
 * `notes` 按行分派（Task 8 fix1 · 复审 Important #1 / 裁定 1）。
 *
 * # 为什么必须在这一层测
 *
 * 计划正文那条 Produces 的判据是一句**行为禁令**：「**不许**把机器行原样显示给用户」。
 * Task 8 落地了 `describeNoteLine` 与按行渲染的 `<Alert>`，但 fixture 的 `notes` 是 `null`
 * ⇒ 整个分支在测试里从不渲染，禁令零覆盖：将来谁把调用点改回 `message={promptSet.notes}`，
 * 198 条用例全绿。本组用例就是堵这个回归洞（fix1 §D-9 的变异自证打的正是它）。
 *
 * `src/i18n/no-hardcoded-strings.test.ts` 里那几条 notes 断言是**静态键集**（键存在、
 * 模板有 `{{stage}}`/`{{detail}}` 两个槽位），不证明「机器行会被解析并走词典」——两者不重叠。
 *
 * # fixture 形状取自后端真值，不是编的
 *
 * `apps/desktop/src-tauri/src/services/prompt_service.rs` 的 `degradation_note()`：
 * `DEGRADED_PREFIX = "degraded "` + `ascii_json(&json!({"stage","code","params"}))`。
 * `serde_json` 的 Map 是 BTreeMap ⇒ **键按字典序**输出（`code` / `params` / `stage`），
 * 该行自带测试 `degradation_note_is_a_single_line_ascii_machine_record` 钉住了这个形状。
 * 散文行取自同文件 `report_quota_shortfall()` 的真实格式串（竞品同框配额不足那条）。
 *
 * ⚠ 复审举例用的 `"code":"llm/timeout"` **不在** `contracts/error-codes.json` 的 44 码里
 * （超时是 `llm/transport` 的 `reason`，不是独立 code）。这里用契约内真实存在的
 * `llm/transport` + `reason:"timeout"`，另有一条用例专门钉「契约外的 code 走 raw passthrough」。
 */
describe('PromptSetPage · notes 按行分派（机器行不许原样上屏）', () => {
  /** 后端 `degradation_note("expansion", IpcError::with_params("llm/transport", [("reason","timeout")]))` 的输出。 */
  const MACHINE_LINE =
    'degraded {"code":"llm/transport","params":{"reason":"timeout"},"stage":"expansion"}';
  /** 后端 `report_quota_shortfall()` 的散文行（既存中文，裁定 §H-2 明令不许顺手改）。 */
  const PROSE_LINE = '竞品「宏宇泵业」的同框 prompt 只有 1 条，低于配额 3 条，其 SOV 仅供参考。';

  /**
   * 整行**恰好**等于词典译文：`{{stage}}` 填 `prompt.promptSet.notes.stage.expansion`，
   * `{{detail}}` 填 `describeIpcError` 对 `llm/transport` + `reason=timeout` 的渲染。
   * 写成字面量而不是在测试里重算一遍——重算等于把生产逻辑抄进测试，判据会跟着实现一起漂。
   */
  const EXPECTED_ZH =
    'AI 扩写未成功，本轮题目改由行业模板与本地改写补足（连接模型服务失败：上游响应超时，请稍后重试，或调低并发与频控设置）';
  const EXPECTED_EN =
    'AI expansion did not succeed; this batch was filled in from industry templates and local rewriting (Could not reach the model provider: the upstream provider timed out, so retry later or lower the concurrency and rate limit settings)';

  /** 静音并计数 console.warn：判据必须是结构化的，不能靠「输出里没有某行」（vitest 5 默认拦 console）。 */
  function captureWarn() {
    return vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  }

  beforeEach(() => mockInvoke.reset());
  afterEach(() => vi.restoreAllMocks());

  it('机器行走词典：整行恰好是 degraded 模板的译文，stage 与 detail 都填对', async () => {
    const warn = captureWarn();
    stub('sufficient', undefined, MACHINE_LINE);
    renderPage();

    const line = await screen.findByText(EXPECTED_ZH);

    // `toBe` 而不是 `toContain`：这一行**不允许**有任何多余字符（前缀、花括号、裸 code 都不行）
    expect(line.textContent).toBe(EXPECTED_ZH);
    expect(warn).not.toHaveBeenCalled();
  });

  it('机器行的机器记号一个都不上屏（degraded 前缀 / JSON 花括号 / 裸 code / stage 记号）', async () => {
    stub('sufficient', undefined, MACHINE_LINE);
    const { container } = renderPage();
    await screen.findByText(EXPECTED_ZH);

    // 这就是那条**行为禁令**本身：机器行不许原样显示给用户
    expect(container.textContent).not.toContain('degraded ');
    expect(container.textContent).not.toContain('{');
    expect(container.textContent).not.toContain('llm/transport');
    expect(container.textContent).not.toContain('"stage"');
    expect(container.textContent).not.toContain('expansion');
  });

  it('既存中文散文行逐字原样渲染（老数据与配额/合规那几行不许被吞）', async () => {
    const warn = captureWarn();
    stub('sufficient', undefined, PROSE_LINE);
    renderPage();

    const line = await screen.findByText(PROSE_LINE);

    expect(line.textContent).toBe(PROSE_LINE);
    expect(warn).not.toHaveBeenCalled();
  });

  it('解析失败（degraded not-json）⇒ 原样渲染 + console.warn 恰好 1 次', async () => {
    const warn = captureWarn();
    stub('sufficient', undefined, 'degraded not-json');
    renderPage();

    const line = await screen.findByText('degraded not-json');

    expect(line.textContent).toBe('degraded not-json');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).toContain('malformed degraded note line');
  });

  it('多行 notes 逐行分派：机器行走词典、散文行原样，互不干扰', async () => {
    const warn = captureWarn();
    stub('sufficient', undefined, [PROSE_LINE, MACHINE_LINE].join('\n'));
    renderPage();

    expect((await screen.findByText(EXPECTED_ZH)).textContent).toBe(EXPECTED_ZH);
    expect(screen.getByText(PROSE_LINE).textContent).toBe(PROSE_LINE);
    expect(warn).not.toHaveBeenCalled();
  });

  it('契约外的 code 走 raw passthrough：露出稳定记号而不是静默半句话', async () => {
    stub(
      'sufficient',
      undefined,
      'degraded {"code":"brand_new/code","params":{},"stage":"rewrite"}',
    );
    renderPage();

    // stage 记号 `rewrite` 有词条 ⇒ 译成「口语化改写」；code 查不到 ⇒ 原样露出（可排查）
    const line = await screen.findByText(/口语化改写未成功/);

    expect(line.textContent).toContain('brand_new/code');
    expect(line.textContent).not.toContain('{');
  });

  it('en-US 下机器行走英文模板（证明 detail 不是硬编码中文）', async () => {
    stub('sufficient', undefined, MACHINE_LINE);
    renderAtRoute(<PromptSetPage />, '/projects/:id/prompts', ROUTE, 'en-US');

    const line = await screen.findByText(EXPECTED_EN);

    expect(line.textContent).toBe(EXPECTED_EN);
    expect(line.textContent).not.toContain('扩写');
  });

  it('自证（对照组）：notes 为空时这一组判据不会假绿——分支确实被渲染过', async () => {
    // `notes: null`（fixture 默认值）⇒ 整个 <Alert> 不渲染。少了这条，上面几条
    // 「findByText 拿到了节点」就有可能被误读成「反正页面里总有这段文字」。
    stub('sufficient', undefined, null);
    const { container } = renderPage();
    await screen.findByText('第 1 版题库');

    expect(container.textContent).not.toContain('未成功');
    expect(screen.queryByText(EXPECTED_ZH)).not.toBeInTheDocument();
  });

});

/**
 * 分组筛选哨兵 `NO_GROUP`（Task 9b §B-0：补 Task 9 复审的**唯一 Important 项**）。
 *
 * Task 9 把哨兵的**值**从 `'未分组'` 改成 `'__ungrouped__'`，并把下拉选项的排序键从 value
 * 换成 label——那是 Task 9 唯一一处值层面的行为变更，却零测试覆盖。本轮**只补覆盖、不改实现**
 * （现值与排序键是复审席判定「严格更安全」的落地形状）。
 *
 * 三条分别钉住：① zh 下那一档的 label 与选项顺序跟抽取前逐字一致；② en 下那一档是英文、
 * 且筛选照样工作；③ 哨兵记号不外泄，并且与一个**真的叫「未分组」的分组**不再碰撞。
 */
describe('PromptSetPage · 分组筛选哨兵 NO_GROUP（§B-0）', () => {
  beforeEach(() => mockInvoke.reset());

  /**
   * 四种分组形态：`null`、纯空白（`groupOf` 会 `trim`）、真实分组「品牌对比」，
   * 以及一个**恰好叫「未分组」的真实分组**。最后这个是哨兵与数据不碰撞的证据——
   * 旧写法（拿中文当 value）在这种数据下会把两者并成一档，筛选语义本来就是坏的。
   */
  function ungroupedItems(): PromptItem[] {
    return [
      makePromptItem(0, { id: 'item-nogroup-0', text: '没有分组的题目 A', group_name: null }),
      makePromptItem(1, { id: 'item-nogroup-1', text: '没有分组的题目 B', group_name: '   ' }),
      makePromptItem(2, {
        id: 'item-cmp',
        text: '品牌对比的题目',
        group_name: '品牌对比',
        intent: 'brand_comparison',
      }),
      makePromptItem(3, {
        id: 'item-named-ungrouped',
        text: '真的叫未分组的题目',
        group_name: '未分组',
      }),
    ];
  }

  /**
   * 只保留 rc-select 的**下拉选项**。
   *
   * 页面上带 `title` 的元素远不止选项（`Form.Item` 的 label、分页按钮、以及 Select 自己回显
   * 选中项的 `.ant-select-selection-item`），而 `aria-selected` 恰好只出现在下拉选项上
   * （实测：选项有、回显那条没有）⇒ 用它过滤既拿得到干净的 DOM 序，又不必写死 antd 的 class。
   */
  function dropdownOptions(elements: HTMLElement[]): HTMLElement[] {
    return elements.filter((element) => element.hasAttribute('aria-selected'));
  }

  it('① zh：无分组那一档的 label 仍是「未分组」，且选项顺序与抽取前逐字一致', async () => {
    stub('sufficient', ungroupedItems());
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('combobox', { name: '按分组筛选' }));
    await screen.findAllByTitle('未分组');

    // 哨兵档与那个真的叫「未分组」的分组是**两个**选项（旧写法会并成一档 ⇒ 这条会红）
    expect(dropdownOptions(screen.getAllByTitle('未分组'))).toHaveLength(2);

    // 排序键从 value 换成 label 之后 zh 顺序不变：真实分组名 `value === label`，哨兵的 zh label
    // （`prompt.promptSet.groupFilterNoGroup`）恰等于它的旧 value；`Array.prototype.sort` 自
    // ES2019 起稳定 ⇒ 两个「未分组」并列时按 `Set` 首现序保持（items[0] 无分组 ⇒ 哨兵在前）。
    expect(
      dropdownOptions(screen.getAllByTitle(/^(全部分组|品牌对比|未分组)$/)).map((element) =>
        element.getAttribute('title'),
      ),
    ).toEqual(['全部分组', '品牌对比', '未分组', '未分组']);
  });

  it('② en：那一档渲染成 Ungrouped，且选中它真的能筛出无分组条目', async () => {
    stub('sufficient', ungroupedItems());
    const user = userEvent.setup();
    renderAtRoute(<PromptSetPage />, '/projects/:id/prompts', ROUTE, 'en-US');
    await screen.findByText('Version 1');

    await user.click(screen.getByRole('combobox', { name: 'Filter by group' }));
    // 真实分组名是数据、en 下照旧是中文（§B-7 Park），所以 'Ungrouped' 只可能命中哨兵那一条
    await user.click(await screen.findByTitle('Ungrouped'));

    const table = screen.getByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3)); // 表头 + 2 条
    expect(within(table).getByText('没有分组的题目 A')).toBeInTheDocument();
    expect(within(table).getByText('没有分组的题目 B')).toBeInTheDocument();
    expect(within(table).queryByText('真的叫未分组的题目')).not.toBeInTheDocument();
    expect(within(table).queryByText('品牌对比的题目')).not.toBeInTheDocument();
  });

  it('③ 哨兵记号不外泄：不进任何 client.* 入参、不进 CSV 导出，且不与真实「未分组」分组碰撞', async () => {
    stub('sufficient', ungroupedItems());
    mockInvoke.stubAlways('export_write_file', () => '/tmp/prompt-set-1-prompts.csv');
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('第 1 版题库');

    await user.click(screen.getByRole('combobox', { name: '按分组筛选' }));
    const ungrouped = dropdownOptions(await screen.findAllByTitle('未分组'));
    expect(ungrouped).toHaveLength(2);
    await user.click(ungrouped[0]); // 哨兵档在前（见①的首现序说明）

    const table = screen.getByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    // 碰撞收益：只筛出**真的没有分组**的两条；那个叫「未分组」的真实分组不在其中
    expect(within(table).queryByText('真的叫未分组的题目')).not.toBeInTheDocument();

    // 走一遍导出（预览 → 系统对话框），把 CSV 那条链的入参也纳入扫描
    await user.click(screen.getByRole('button', { name: /导出 CSV/ }));
    await screen.findByDisplayValue(/text,intent,weight/);
    await user.click(screen.getByRole('button', { name: /下载文件/ }));
    await waitFor(() => expect(mockInvoke.callsOf('export_write_file')).toHaveLength(1));
    // CSV 导出只传 setId，不带任何分组信息
    // 简报 §B-0 散文里写的是「只传 setId」，实测 `client.promptSetExportCsv` 传的是 `{ id }`
    expect(mockInvoke.lastArgsOf('prompt_set_export_csv')).toEqual({ id: SET_ID });

    // 哨兵只活在组件内状态（`groupFilter`）里：任何一次 IPC 的入参都不许出现它
    expect(
      mockInvoke
        .allCalls()
        .filter((call) => JSON.stringify(call.args).includes('__ungrouped__'))
        .map((call) => call.cmd),
    ).toEqual([]);
    // 正向对照：同一份扫描对**真的会出现在入参里的**记号是抓得到的（证明上面那条非永真）
    expect(
      mockInvoke
        .allCalls()
        .filter((call) => JSON.stringify(call.args).includes(SET_ID))
        .map((call) => call.cmd),
    ).not.toEqual([]);
  });
});

describe('PromptSetPage · 分组列回落词典（P1-03）', () => {
  beforeEach(() => mockInvoke.reset());

  /**
   * P1-03（2026-11-07 测试报告）：真后端不再把中文枚举标签写进 `group_name`
   * （`PromptItem::new` / csv 导入给 `null`），分组列必须回落到**词典**标签——
   * en-US 下显示英文；用户自己起过的分组名是数据，原样显示。
   */
  it('group_name 为 null 时 en-US 分组列显示词典英文标签', async () => {
    stub('sufficient', [
      makePromptItem(0, { id: 'item-null-group', group_name: null }),
      makePromptItem(1, { id: 'item-own-group', group_name: '我自己起的组名' }),
    ]);
    renderAtRoute(<PromptSetPage />, '/projects/:id/prompts', ROUTE, 'en-US');

    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    const nullRow = rows.find((row) => (row.textContent ?? '').includes('编号 0'));
    const ownRow = rows.find((row) => (row.textContent ?? '').includes('编号 1'));
    expect(nullRow, 'group_name=null 的行').toBeDefined();
    expect(ownRow, '用户自填分组的行').toBeDefined();
    // 意图列与分组列都会显示词典标签 ⇒ 行内至少一处英文标签
    await waitFor(() =>
      expect(within(nullRow as HTMLElement).getAllByText('Category awareness').length).toBeGreaterThan(0),
    );
    expect(within(ownRow as HTMLElement).getByText('我自己起的组名')).toBeInTheDocument();
    // 中文枚举标签不得再上屏（这正是 P1-03 的泄漏面）
    expect(within(table).queryByText('品类认知')).not.toBeInTheDocument();
  });
});
