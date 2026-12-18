/**
 * 品牌实体卡（Task 8 填入）。
 *
 * `fields.*` 的键名逐字等于 `components/entity-fields.ts` 里 `FieldDescriptor.path`
 * （稳定 id，也是数据库列名），因此**数据表加字段时键名不用另想**。
 * 裁定 B-3：这些是**实体卡字段标签**，与 Task 7 占用的 `fields.*`（`validation/failed`
 * 的 `field` 参数）语义不同——两侧集合只部分重叠（`aliases` / `products` 都出现，
 * 但一个是校验报错里指的字段、一个是卡上的展示标签），所以刻意不合并。
 *
 * 覆盖断言在 `src/i18n/no-hardcoded-strings.test.ts`（B-4）：它遍历 `ENTITY_FIELDS`
 * 与 `WIZARD_STEPS`，断言每个 key 两侧都 `exists`。扫描测试抓不到从数据表读出的变量 key，
 * 忘建词条是**静默**的，所以必须有这条。
 */
const entity = {
  fields: {
    standard_name: '标准名',
    aliases: '品牌别名',
    founded_year: '成立年份',
    qualifications: '资质认证',
    products: '产品与参数',
    // 🔴 下面四个是**已退出实体卡**的字段标签（spec 2026-10-01 · DR-59 / DR-62）：
    // 报价并进 `products[].price`，案例 / 差异化卖点 / 官方口径迁进知识库。
    // 标签**刻意保留**：真后端的 `ALL_FIELDS` 仍是 11 个，历史修订留痕与事实核查记录里
    // 还会出现这些 `field_path`，查不到标签就会在界面上露出裸记号。
    // ⚠ 因此 `entity.fields.*` 的键集 ⊋ `ENTITY_FIELDS`（7 项），B-4 只断言单向包含。
    price_range: '价格区间',
    service_regions: '服务地域',
    cases: '客户案例',
    differentiators: '差异化卖点',
    official_tone: '官方口径',
    contact: '联系方式',
    // 下面两个是**事实核查**会出现的字段记号（不属于实体卡字段表）：
    // - `brand`：旧版本解析提示只给了一个示例、模型自造的字段（2026-12-18 报障里那串同名链接），
    //   库里仍有历史行；新解析已归一成 `unknown`，这里只为历史数据不露机器记号。
    // - `unknown`：解析服务把「实体卡枚举之外 / 无法归类」的模型输出统一归一到的哨兵。
    brand: '品牌信息',
    unknown: '其他信息',
  },

  /**
   * `FieldStatus` 的**标签本体**与 Tooltip 解释，两者都按枚举 id 建键、并排放在一起。
   *
   * `fieldStatuses.<id>` 的 zh 值逐字抄自被删掉的 `api/types.ts` `FIELD_STATUS_LABELS`；
   * 运行时清单是语言中立的 `FIELD_STATUS_VALUES`，查标签走 `src/i18n/enum-label.ts` 的
   * `enumLabel`（查不到回退 id 本身），哨兵在 `src/i18n/enum-label.test.tsx`。
   * 两者刻意不合并：`fieldStatusHint` 是整句解释、显示在 Tooltip 里，
   * `fieldStatuses` 是短标签、要塞进 `Tag` 与状态单选。
   *
   * ⚠ 都不许挪进 `fields.*`：`dictionary.test.ts` 那条「en 标签头名词必须单数」的守卫只遍历
   * `fields.*`（那里的标签会被拼进 `errors.reasons.*` 的谓语句才有主谓一致问题），
   * 而枚举标签是独立选项 / Tag、从不拼句。
   */
  fieldStatuses: {
    official: '官方口径',
    pending: '待确认',
    disputed: '存疑',
  },

  fieldStatusHint: {
    official: '与官方口径一致，可直接用于内容生产',
    pending: 'AI 抽取或人工待确认，使用前请核对',
    disputed: '与公开信息存在冲突，需人工裁决',
  },

  revisions: {
    empty: '还没有修订记录',
  },

  fieldCard: {
    optional: '（选填）',
    jsonParseFailed: 'JSON 解析失败：{{detail}}',
    tagsPlaceholder: '输入后回车添加',
    yearPlaceholder: '例如：2006',
  },

  autobuild: {
    title: '域名自动建档',
    scopeHint: '仅抓自有域名，遵守 robots.txt，最多 8 页',
    domainPlaceholder: '例如：www.hongyu-pump.com',
    submit: '自动建档',
    running: '正在抓取官网并抽取实体卡…',
    emptyDomain: '请输入要抓取的官网域名，例如 www.example.com',
    success: '自动建档完成，字段完整率 {{percent}}%',
    degraded:
      '已抓取官网，但 AI 抽取未完成（字段来自建项资料）；请检查「设置 → 模型服务」后重试。',
  },

  /**
   * 页面自身的文案（Task 9，`pages/EntityCardPage.tsx`）。
   *
   * `sourceAi` 的两个槽位装的是**后端给的 provider id 与模型名**（该显示的数据，不是待抽的
   * 文案）；`model` 为 `null` 时组件传空串，模板因此把它放在行末——渲染结果与抽取前逐字一致
   * （含那个尾随空格），不给存量断言制造无谓的漂移。
   */
  card: {
    title: '品牌实体卡',
    loadFailed: '加载实体卡失败',
    fieldUpdated: '字段已更新，修订已留痕',
    empty: '还没有实体卡，请先用上方「自动建档」抓取官网；这不是错误，填网址即可生成。',
    completeness: '字段完整率',
    sourceAi: 'AI 抽取：{{provider}} {{model}}',
    sourceManual: '人工录入',
    degradedTitle: '已抓取 {{pages}} 个页面，但 AI 抽取未完成',
    degradedBody:
      '当前字段来自建项资料，不是官网内容。请检查「设置 → 模型服务」的模型名与 API Key，保存后重新自动建档。',
    degradedAction: '前往模型服务设置',
    sourceCrawledNoAi: '官网已抓取 · AI 抽取未完成',
    revisions: '修订历史',
  },
};

export default entity;
