import type { ReactNode } from 'react';
import { Tabs, theme } from 'antd';
import { useTranslation } from 'react-i18next';

/** 四个工作区（2026-12-02 重排版）。 */
export type ArticleTab = 'review' | 'schedules' | 'templates' | 'directions';

export interface ArticleWorkspaceCounts {
  review: number;
  schedules: number;
  templates: number;
  directions: number;
}

export interface ArticleWorkspaceTabsProps {
  activeKey: ArticleTab;
  onChange: (key: ArticleTab) => void;
  /** Tab 角标：分别用文章 / 排期 / 模板 / 方向的**总数**，不受评审筛选影响。 */
  counts: ArticleWorkspaceCounts;
  panes: Record<ArticleTab, ReactNode>;
}

/**
 * 文章管理的四个工作区 Tab（spec `2026-12-02-article-studio-layout-redesign.md`）。
 *
 * # 为什么不是三栏同屏
 * 旧版把方向 / 模板 / 排期与评审放进 260 / 400 / 300px 的竖栏，宽表只能横向滚动，
 * 评审队列只剩「标题 / 操作」两列。飞书式的做法是**一级 Tab + 整行内容区**：
 * 每个工作区都拿到完整宽度，默认落在每天都要用的「文章评审」。
 *
 * # 顺序按使用频率，不按生产链
 * 生产链仍是「方向 → 模板 → 排期 → 评审」，但页面打开时用户多半是来审稿的，
 * 所以 Tab 顺序是评审 / 排期 / 模板 / 方向；页头那句 lead 继续解释生产链。
 */
export default function ArticleWorkspaceTabs({
  activeKey,
  onChange,
  counts,
  panes,
}: ArticleWorkspaceTabsProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  const label = (text: string, total: number) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {text}
      <span
        style={{
          minWidth: 20,
          padding: '0 6px',
          borderRadius: 10,
          background: token.colorFillTertiary,
          color: token.colorTextSecondary,
          fontSize: 11,
          lineHeight: '18px',
          textAlign: 'center',
        }}
      >
        {total}
      </span>
    </span>
  );

  return (
    <Tabs
      activeKey={activeKey}
      onChange={(key) => onChange(key as ArticleTab)}
      items={[
        {
          key: 'review',
          label: label(t('article.tabs.review'), counts.review),
          children: panes.review,
        },
        {
          key: 'schedules',
          label: label(t('article.tabs.schedules'), counts.schedules),
          children: panes.schedules,
        },
        {
          key: 'templates',
          label: label(t('article.tabs.templates'), counts.templates),
          children: panes.templates,
        },
        {
          key: 'directions',
          label: label(t('article.tabs.directions'), counts.directions),
          children: panes.directions,
        },
      ]}
    />
  );
}
