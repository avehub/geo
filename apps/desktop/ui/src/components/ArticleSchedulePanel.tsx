import { PlusOutlined } from '@ant-design/icons';
import { Button, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import type { ArticleSchedule } from '../api/types';
import ArticleScheduleTable from './ArticleScheduleTable';

export interface ArticleSchedulePanelProps {
  rows: ArticleSchedule[];
  loading: boolean;
  templateNameOf: (templateId: string) => string;
  runBusyId: string | null;
  onCreate: () => void;
  onEdit: (row: ArticleSchedule) => void;
  onToggle: (row: ArticleSchedule, enabled: boolean) => void;
  onRunNow: (row: ArticleSchedule) => void;
}

/**
 * ③ 生成排期工作区（2026-12-02 重排版，spec `2026-12-02-article-studio-layout-redesign.md`）。
 *
 * 从旧「排期与文章」栏里拆出来，独占一个 Tab：排期表有 8 列，塞进 300px 侧栏时
 * 只剩「绑定模板 / 操作」两列可见，频率、时间、下次运行全被横向滚动藏掉。
 *
 * 「立即运行」成功后由页面层切到文章评审并筛「待审核」——排期与产出仍是同一条因果链，
 * 只是不再用两节上下同屏来表达。演示模式没有定时器，这句边界由全局说明承担。
 *
 * 纯展示组件：写路径全在页面层，本组件不直连 IPC。
 */
export default function ArticleSchedulePanel({
  rows,
  loading,
  templateNameOf,
  runBusyId,
  onCreate,
  onEdit,
  onToggle,
  onRunNow,
}: ArticleSchedulePanelProps) {
  const { t } = useTranslation();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: 0, maxWidth: 760 }}>
          {t('article.schedules.hint')}
        </Typography.Paragraph>
        <Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>
          {t('article.schedules.create')}
        </Button>
      </div>
      <ArticleScheduleTable
        rows={rows}
        loading={loading}
        templateNameOf={templateNameOf}
        busyId={runBusyId}
        onToggle={onToggle}
        onRunNow={onRunNow}
        onEdit={onEdit}
      />
    </div>
  );
}
