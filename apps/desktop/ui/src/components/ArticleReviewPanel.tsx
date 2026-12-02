import { CheckOutlined, CloseOutlined, DownloadOutlined } from '@ant-design/icons';
import { Button, Segmented, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import type { Article, ArticleStatus } from '../api/types';
import { ARTICLE_STATUS_VALUES } from '../api/types';
import { enumLabel } from '../i18n/enum-label';
import ArticleReviewTable from './ArticleReviewTable';
import DisabledHint from './DisabledHint';

/** 状态筛选的取值：三档评审态 + 「全部」。 */
export type ArticleStatusFilter = ArticleStatus | 'all';

export interface ArticleReviewCounts {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
}

export interface ArticleReviewPanelProps {
  /** 当前筛选下的行（服务端按 `status` 过滤）。 */
  rows: Article[];
  loading: boolean;
  /** 全量计数：Tab 角标与汇总条都用它，不受当前筛选影响。 */
  counts: ArticleReviewCounts;
  statusFilter: ArticleStatusFilter;
  onStatusFilterChange: (status: ArticleStatusFilter) => void;
  selectedIds: string[];
  onSelectIds: (ids: string[]) => void;
  directionTitleOf: (directionId: string) => string;
  templateNameOf: (templateId: string) => string;
  approving?: boolean;
  rejecting?: boolean;
  /** 导出闸门（`api/article-compose.ts`）：零条「已通过」时置灰。 */
  exportDisabled: boolean;
  onApprove: () => void;
  onReject: () => void;
  onExport: () => void;
  onPreview: (row: Article) => void;
}

/**
 * ③ 文章评审工作区（2026-12-02 重排版，spec `2026-12-02-article-studio-layout-redesign.md`）。
 *
 * # 为什么从「排期与文章」里拆出来
 * 旧版把排期表与评审队列上下塞进 300px 宽的一栏，标题列被挤到只剩两个汉字，
 * 评审要横向滚动才能看到状态。评审是这一页**每天都要做**的动作，所以拆成独立 Tab、
 * 占满整行宽度，并作为默认页。
 *
 * # 筛选是**服务端**的
 * 分段控件只改 `article_list` 的 `status` 入参，不在前端过滤：真后端接生成管线后
 * 文章数是三位数起，前端过滤只对"整份清单都在手上"成立。
 *
 * # 汇总条与筛选分开放
 * 分段控件回答"现在看哪一档"，汇总条回答"总共什么情况"；两者都常驻，
 * 避免用户切到「待审核」之后忘记还有多少已通过 / 已打回。
 */
export default function ArticleReviewPanel({
  rows,
  loading,
  counts,
  statusFilter,
  onStatusFilterChange,
  selectedIds,
  onSelectIds,
  directionTitleOf,
  templateNameOf,
  approving = false,
  rejecting = false,
  exportDisabled,
  onApprove,
  onReject,
  onExport,
  onPreview,
}: ArticleReviewPanelProps) {
  const { t } = useTranslation();

  return (
    <div
      role="region"
      aria-label={t('article.review.title')}
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <Space wrap size={12}>
          <div role="group" aria-label={t('article.review.filterAria')} data-testid="article-status-filter">
            <Segmented<ArticleStatusFilter>
              value={statusFilter}
              onChange={(next) => onStatusFilterChange(next)}
              options={[
                { value: 'all', label: t('article.review.filterAll') },
                ...ARTICLE_STATUS_VALUES.map((status) => ({
                  value: status,
                  label: enumLabel(t, 'article.statuses', status),
                })),
              ]}
            />
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('article.review.summary', { ...counts })}
          </Typography.Text>
        </Space>
        <Space wrap size={8}>
          <DisabledHint hint={selectedIds.length === 0 ? t('article.review.needSelection') : null}>
            <Button
              type="primary"
              icon={<CheckOutlined />}
              disabled={selectedIds.length === 0}
              loading={approving}
              onClick={onApprove}
            >
              {t('article.review.approveCount', { selected: selectedIds.length })}
            </Button>
          </DisabledHint>
          <DisabledHint hint={selectedIds.length === 0 ? t('article.review.needSelection') : null}>
            <Button
              danger
              icon={<CloseOutlined />}
              disabled={selectedIds.length === 0}
              loading={rejecting}
              onClick={onReject}
            >
              {t('article.review.rejectCount', { selected: selectedIds.length })}
            </Button>
          </DisabledHint>
          <DisabledHint hint={exportDisabled ? t('article.review.exportDisabled') : null}>
            <Button icon={<DownloadOutlined />} disabled={exportDisabled} onClick={onExport}>
              {t('article.review.export')}
            </Button>
          </DisabledHint>
        </Space>
      </div>

      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
        {t('article.review.hint')}
      </Typography.Paragraph>

      <ArticleReviewTable
        rows={rows}
        loading={loading}
        selectedIds={selectedIds}
        directionTitleOf={directionTitleOf}
        templateNameOf={templateNameOf}
        onSelectIds={onSelectIds}
        onPreview={onPreview}
      />
    </div>
  );
}
