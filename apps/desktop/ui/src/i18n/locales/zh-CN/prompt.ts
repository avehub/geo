/**
 * Prompt 题库（Task 8 填入）：生成面板、表格、单条编辑器、竞品编辑器与 CSV 导入导出。
 *
 * # `csv.reasons.*` 为什么在这里而不在 `errors.reasons.*`
 *
 * 裁定 B-5 要求行错误走「code 级覆写优先 → `errors.reasons.<reason>` 兜底」，控制器建议的
 * 键形状是 `errors.csv.<reason>`。**这里换成了 `prompt.csv.reasons.<reason>`**，两条理由：
 * 1. `src/i18n/locales/{zh-CN,en-US}/errors.ts` **不在本任务的写集内**（简报 §C 只允许
 *    `{common,project,prompt,entity,settings}` 五个 namespace），写进去 §D-5 的越界自查就不是 0 行；
 * 2. `src/i18n/dictionary.test.ts` 的「结构闭合」用例把 `errors` 下的叶子钉成**六类**
 *    （code / reasons / kinds / transport / skip_tokens / fragments），多一个 `errors.csv.*`
 *    当场就是"不属于任何一类的键"。
 * CSV 导入导出本来就只有题库页这一个 surface，放 `prompt` 下语义也更贴。
 *
 * # `csv.reasons.not_allowed` 是**独立的合规模板**，不含 `{{value}}`
 *
 * CSV 导入里的 `not_allowed` 只可能来自广告法红线检查（`crates/geo-domain/src/csv_io.rs`
 * 的 `compliance::check` 那一支），它的 `params.value` 装的是**命中的红线词**，
 * 而 `RowFailure::from_geo` 原样透传 ⇒ 这是 Task 7 那条红线泄漏面的**第二次出现**
 * （复审 F-3a）。所以模板只说"含需改写的表述"，且 `mayEchoParamValue('not_allowed')`
 * 为 false，`errors.fragments.param_value` 那段也不会被追加。
 * 反面：`invalid_format` 的 `value` 是用户填的原始单元格内容（该显示的数据），
 * 它在 allowlist 里，照常追加。两条断言在 `src/api/errors.test.ts`。
 *
 * # `promptSet.notes.*`（裁定 B-6）
 *
 * 后端 `degradation_note()` 发的是 `degraded ` + 紧凑 JSON 的**单行 ASCII 机器行**
 * （`apps/desktop/src-tauri/src/services/prompt_service.rs`），字段是 `stage` / `code` / `params`。
 * 机器行不许原样显示给用户，由 `PromptSetPage` 按行分派到这里；散文行与老数据原样渲染。
 */
const prompt = {
  generate: {
    title: '生成题库',
    targetCount: '目标条数',
    repeatCount: '重复采样',
    industryHint: '行业：{{industry}}（自动跟随项目档案，不再手动选择模板）',
    intents: '意图覆盖',
    submit: '生成题库',
    pipeline: '管线：行业问法展开 → AI 扩写 → 口语化改写 → 竞品同框 → 去重 → 版本化快照',
  },

  /**
   * 意图（`IntentCategory`）与来源（`PromptSource`）的枚举标签。
   *
   * 键名逐字 = 枚举值本身（snake_case 稳定 id），与 `settings.providers.<id>`、
   * `entity.fieldStatusHint.<id>` 的既有风格一致；zh 值逐字抄自被删掉的 `api/types.ts`
   * `INTENT_LABELS` / `PROMPT_SOURCE_LABELS`，一个字的措辞都没改。两者的**运行时清单**换成了
   * 语言中立的 `INTENT_VALUES` / `PROMPT_SOURCE_VALUES`（选项顺序 = 值清单顺序 = 原映射键顺序）。
   *
   * 组件一律通过 `src/i18n/enum-label.ts` 的 `enumLabel` 查这里（查不到回退 id 本身）。
   * 动态键对 `no-hardcoded-strings.test.ts` 结构性不可见 ⇒ 键集与 zh 真值由
   * `src/i18n/enum-label.test.tsx` 的五段式哨兵钉住。
   *
   * ⚠ 不能挂在 `generate.intents` 下面：那个键已经是叶子字符串（`'意图覆盖'`），
   * 叶子变子树会让 `ResourceBundle` 类型当场冲突。
   */
  intents: {
    category_awareness: '品类认知',
    purchase_recommendation: '选购推荐',
    brand_comparison: '品牌对比',
    pricing_plan: '价格方案',
    local_service: '本地服务',
    after_sales_reputation: '售后口碑',
    professional_long_tail: '专业长尾',
  },

  sources: {
    template: '模板',
    generated: 'AI 生成',
    rewritten: '口语化改写',
    manual: '人工',
    imported: 'CSV 导入',
  },

  /**
   * 样本量纪律（产品文档第 4 节）。
   *
   * `warnings.*` 的键名逐字 = `SampleSizeGrade` 的稳定 id，zh 值逐字抄自被删掉的
   * `SAMPLE_SIZE_WARNINGS`（它当初复用后端 `SampleSizeGrade::warning_zh()`），
   * **只有写死的 60 / 30 换成了插值**：数字必须与 `api/constants.ts` 的
   * `SUFFICIENT_SAMPLE_SIZE` / `MINIMUM_SAMPLE_SIZE` 同源，词典里不许再写死一遍。
   *
   * ⚠ 这是 `Partial`：`sufficient` **没有**告警键（`SampleSizeAlert` 对它渲染 `null`），
   * 不要为了「键集相等」给它编一条空告警。
   *
   * ⚠ 插值变量刻意不叫 `count`：i18next 见到 `count` 会走复数分支去找 `key_one`/`key_other`
   * （本词典没有这两条 ⇒ 静默回落）。`detail` 的 `{{total}}` 是同一条纪律。
   */
  sampleSize: {
    detail: '当前题库共 {{total}} 条 prompt。建议补齐到 {{target}} 条以上再对外汇报分数。',
    warnings: {
      directional: '样本不足，仅供方向性参考：当前 prompt 数低于 {{sufficient}} 条，波动区间较大。',
      insufficient: '样本不足（<{{minimum}} 条），不提供精确分数，仅供方向性参考。',
    },
  },

  table: {
    text: 'Prompt',
    intent: '意图',
    weight: '权重',
    weightAria: '权重 {{text}}',
    group: '分组',
    tags: '标签',
    source: '来源',
    competitors: '同框竞品',
    repeatCount: '采样',
    repeatCountAria: '采样次数 {{text}}',
    deleteHint: '删除后不可恢复，可先导出 CSV 备份',
    empty: '题库为空，点上方「生成题库」开始',
  },

  editor: {
    addTitle: '新增 prompt',
    editTitle: '编辑 prompt',
    text: 'Prompt 文本',
    textRequired: '请输入 prompt 文本',
    textTooLong: '不能超过 {{max}} 字',
    intent: '意图',
    intentRequired: '请选择意图',
    weight: '权重',
    weightTooltip: '1–5，核心词加权，越高越先采集',
    repeatCount: '采样次数',
    repeatCountTooltip: '1–3，P0-B 采集时这条 prompt 重复问几次',
    group: '分组',
    groupTooltip: '留空则按意图自动归组',
    groupPlaceholder: '留空按意图归组',
    tags: '标签',
    tagsTooltip: '输入后回车添加；生成管线打的标签（如「竞品同框」）也在这里改',
    tagsPlaceholder: '输入标签后回车',
  },

  /** 建项向导第 5 步。`MIN_COMPETITORS` / `MAX_COMPETITORS` 由组件传入插值。 */
  competitors: {
    intro:
      '填写 {{min}}–{{max}} 家直接竞品。题库会自动生成「本品牌 vs 竞品」同框 prompt，用于后续计算 Share of Voice。',
    tooFew: '至少填写 {{min}} 家竞品（当前 {{current}} 家）',
    tooFewDetail: '竞品不足会导致「品牌对比」类 prompt 无法覆盖，SOV 指标不可用。',
    tooMany: '竞品不能超过 {{max}} 家',
    nameTooLong: '竞品名称不能超过 {{max}} 字',
    namePlaceholder: '竞品名称',
    websitePlaceholder: '竞品官网（可选）',
    removeAria: '删除该竞品',
    add: '添加竞品',
  },

  csv: {
    export: '导出 CSV',
    import: '导入 CSV',
    exportPreviewTitle: '导出 CSV 预览',
    download: '下载文件',
    exported: 'CSV 已导出：{{path}}',
    exportHint: '共 {{lines}} 行（含表头 {{columns}} 列），UTF-8 带 BOM，可直接用 Excel 打开。',
    confirmImport: '确认导入',
    emptyWarning: '请先粘贴 CSV 内容',
    importHint: '表头必须是：{{header}}。导入会替换当前题库条目，并生成新的内容哈希。',
    importPlaceholder:
      'text,intent,weight,group_name,tags,source,repeat_count\n宏宇泵业靠谱吗？,purchase_recommendation,3,选购推荐,,manual,1',
    importSummary: '导入 {{imported}} 条，失败 {{failed}} 行',
    /** 行错误的**外壳**（裁定 B-5）：语序在两种语言里不同，所以不许在组件里拼接。 */
    rowError: '第 {{row}} 行：{{detail}}',
    reasons: {
      required: '必填的 prompt 文本为空',
      too_long: 'prompt 文本超过 {{limit}} 字上限',
      not_allowed: '含广告法禁用表述，请改写后再提交',
      invalid_format: '这一格的内容格式不正确',
      out_of_range: '数值超出允许范围（{{expected}}）',
    },
  },

  promptSet: {
    /**
     * 页面自身的文案（Task 9，`pages/PromptSetPage.tsx`）。`notes.*` 是 Task 8 建的**机器行**
     * 渲染，两者刻意分开：前者由页面骨架消费，后者由 `describeNoteLine` 按后端 `stage` 拼键。
     *
     * ⚠ 插值变量一律**不叫 `count`**：i18next 见到 `count` 会走复数分支去找 `key_one`/`key_other`
     * （与上面 `sampleSize.detail` 用 `{{total}}` 是同一条纪律）。
     *
     * `groupFilterNoGroup` 是分组筛选器里「没有分组」那一档的**展示文案**；组件侧的筛选值改成
     * 稳定 ASCII 记号 `NO_GROUP`，不再把中文当 value——否则 en locale 下 Select 的 value 仍是中文。
     */
    title: 'Prompt 题库',
    selectAria: '选择题库版本',
    loadFailed: '加载题库失败',
    empty: '还没有题库。设置好生成参数后点「生成题库」，系统会产出 60–100 条覆盖 7 类意图的中文口语化 prompt，并保存为一个带内容哈希的版本快照。',
    version: '第 {{version}} 版',
    itemCount: '共 {{total}} 条',
    contentHash: '内容哈希 {{hash}}',
    metricSpec: '口径 {{spec}}',
    dedupe: '去重检查',
    dedupeSummary: '重复对：{{pairs}}，合并移除：{{removed}}，保留：{{kept}}',
    generated: '已生成 {{total}} 条 prompt（第 {{version}} 版）',
    added: '已新增 1 条，当前共 {{total}} 条',
    removed: '已删除 {{deleted}} 条，剩余 {{total}} 条',
    updated: '已更新',
    addPrompt: '新增 prompt',
    deleteSelected: '删除选中',
    deleteSelectedCount: '删除选中（{{selected}}）',
    deleteConfirmTitle: '删除选中的 {{total}} 条 prompt？',
    /**
     * 🔴 **不承诺「重算」**：`sample_size_grade` 在 demo 里是静态继承的（AGENTS 规则 9 / 异常表 E-7：
     * 分级阈值属领域算法），原文案写着「内容哈希与样本量分级会重算」——那是**会上屏的过度承诺**，
     * 产品负责人在 demo 里删一条题库就会看见界面撒谎。真后端确实两者都重算
     * （`PromptSet::refresh()`），所以「不承诺」在两种运行时下都不算少说真话。
     * 常驻判据在 `i18n/dictionary.test.ts`（词典任何叶子都不许把「分级」与「重算」写在一起）。
     */
    deleteConfirmContent: '删除后不可恢复（可先导出 CSV 备份）。',
    deleteConfirmOk: '确认删除',
    filtered: '筛出 {{shown}} / {{total}} 条',
    intentFilterAll: '全部（{{total}}）',
    groupFilterAll: '全部分组',
    groupFilterNoGroup: '未分组',
    groupFilterAria: '按分组筛选',
    sourceFilterAll: '全部来源',
    sourceFilterAria: '按来源筛选',

    notes: {
      degraded: '{{stage}}未成功，本轮题目改由行业模板与本地改写补足（{{detail}}）',
      stage: {
        expansion: 'AI 扩写',
        rewrite: '口语化改写',
      },
    },
  },
};

export default prompt;
