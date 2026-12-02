# 站长数据 · 平台优先展示（2026-12-02）

> 状态：产品负责人 2026-12-02 确认并执行。
> 上游规格：`2026-10-12-webmaster-data-integration-design.md`（DR-91 / DR-92 / DR-104 / DR-111 / DR-118）。
> 本文只改**展示层**与 **demo 种子覆盖面**；命令面、归一算法、汇总口径与 `search-compose.ts` 不变。

## 1. 裁定

站长数据页的「数据源」区域改成**平台优先**：

1. 主区只展示 **Google / Bing / 百度** 三个平台卡；
2. 百度的《AI 流量分析》与「索引量 / 流量与关键词」是**百度平台下的两个数据项**，不再各占一张平台卡；
3. 头条搜索、百度统计、人工填报**直接隐藏**（不是折叠、不是二期提示）；
4. 删除「该接哪几个平台」接入建议卡；
5. 删除「自动采集」状态卡（L1 覆盖 / L2 令牌状态 / 自绘趋势与边界说明）；
6. 跨平台汇总及其以下（筛选、AI 引用表现、C 类平台独有维度、抽样对账、关键词明细、优化机会）保持原有功能与口径。

## 2. 目标结构

```text
页头 + OAuth 提示 + 商标说明
数据源
┌ 百度 ───────────────┐ ┌ Google ──────────────┐ ┌ 必应 ────────────────┐
│ 百度搜索资源平台      │ │ Google Search Console │ │ Bing Webmaster Tools  │
│ 2 / 2 项已接入        │ │ 1 / 1 项已接入        │ │ 1 / 1 项已接入        │
│ • AI 流量分析         │ │ • 搜索效果            │ │ • 搜索表现            │
│ • 索引量 / 流量与关键词│ │                       │ │                       │
└───────────────────────┘ └───────────────────────┘ └───────────────────────┘
三层归一说明
跨平台汇总 + 筛选
AI 引用表现 / C 类平台独有维度 / 抽样对账 / 关键词明细 / 优化机会
```

平台卡上只保留：平台短名 + 产品全名、接入项数、每个数据项的状态 / 完整性 / 数据截至日 / 配置入口。
接入形态徽章、站点地址、最近自检结论**收回配置侧滑**，不在卡上重复。

## 3. 数据与口径

- `SearchSourceKind` 仍是 9 值；`SEARCH_SOURCE_CATALOG` 仍保留 9 行，**不删枚举、不删 Rust 目录表**。
- 新增展示层平台分组：`SEARCH_PLATFORM_CATALOG`（baidu / google / bing），只描述“哪几个源放在同一张平台卡里”。
- demo 种子只保留三个主平台的四个源：`baidu_ziyuan_ai` / `baidu_ziyuan` / `gsc` / `bing_wmt`。
- 头条 / 百度统计 / 人工填报从 demo 种子中移除（源行、指标行、C 类留档、流量分布一起走）。
- 汇总数字按剩余四个源重算；`search-compose.ts` 的 A/B/C 三层口径、区间收敛、旗标逻辑不改。
- 平台筛选器本轮**仍按数据源粒度**展示四个勾选项（百度两个数据项 + GSC + Bing）；是否进一步收成三个平台勾选项，留待产品确认后另开 task。

## 4. 明确不做

- 不新增 / 删除 IPC 命令；
- 不改 `search_board` DTO（`traffic_split` / `self_index_summary` 字段保留，demo 端回空 / 保留快照）；
- 不改 Rust 侧源目录与 `geo-domain` 枚举；
- 不在 demo 里实现任何新的汇总 / 机会算法（规则 9）；
- 不把头条 / 百度统计 / 人工填报补回 UI 的隐藏入口。

## 5. 验收

1. `mise run web` 下站长数据页主区只有百度 / Google / 必应三张平台卡；
2. 百度卡内能看到「AI 流量分析」与「索引量 / 流量与关键词」两个数据项；
3. 头条 / 百度统计 / 人工填报 / 搜狗 / 360 在页面上没有任何入口或提示；
4. 「自动采集」卡与「该接哪几个平台」卡不再渲染；
5. 跨平台汇总、筛选、AI 引用表现、C 类平台独有维度、抽样对账、关键词明细、优化机会仍可用；
6. 中英文词典均无裸键，en-US 页面无未解释的中文 chrome；
7. `mise run check` 全绿（若被无关 WIP 挡住，按 AGENTS 的兜底条款报告并只提交本任务写集）。

## 6. 涉及文件

- `apps/desktop/ui/src/api/search-catalog.ts` / `search-catalog.test.ts`
- `apps/desktop/ui/src/components/SearchSourceCards.tsx`
- `apps/desktop/ui/src/components/AutoCollectStatusCard.tsx`（删除）
- `apps/desktop/ui/src/pages/WebmasterDataPage.tsx` / `WebmasterDataPage.test.tsx`
- `apps/desktop/ui/src/demo/seed/search-data.ts` / `demo/seed.test.ts` / `demo/handlers/search.test.ts`
- `apps/desktop/ui/src/i18n/locales/{zh-CN,en-US}/webmaster-data.ts`
- `apps/desktop/ui/src/pages/OverviewPage.test.tsx`（汇总数字随种子重算）
- 差异台账 E-84、`current-state.md`、`docs/README.md`
