import { useState } from 'react';
import { Button, Popover, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import type { FactCheckIssue } from '../api/types';
import { enumLabel } from '../i18n/enum-label';

/** 同一字段下的一组核查问题。`fieldPath` 是分组键，标签在渲染时查词典。 */
interface EvidenceGroup {
  fieldPath: string;
  issues: FactCheckIssue[];
}

/**
 * 处方展开行里的「关联证据」。
 *
 * # 为什么要分组（2026-12-18 用户报障）
 * 真实后端的 `build_actions` 按 `field_path` 聚合核查问题 ⇒ **一条事实纠错处方里的证据
 * 天生是同一个字段**。逐条渲染就变成 8 个一模一样的「brand」链接：既看不出有几条，
 * 又把展开行撑成一片同名链接。这里按字段合并成一个 `字段 × 条数` 入口，点开才逐条列出
 * （题目 + 引擎 + 问题类型），每条仍下钻到原始回答——信息一条不少，重复却不占地方。
 *
 * # 单条不套弹层
 * 只有一条证据时直接打开抽屉：多一层「先点分组再点证据」没有收益。
 *
 * # 查不到的 id 不吞
 * `evidence_issue_ids` 指向的核查问题在索引里缺失时，保留原始 id 的 Tag——处方与证据对不上
 * 是产品负责人最该看见的破绽（同 `ActionTable` 头注释），藏起来反而糟。
 */
export default function ActionEvidenceLinks({
  issueIds,
  issueIndex,
  onOpenEvidence,
}: {
  issueIds: string[];
  issueIndex: Map<string, FactCheckIssue>;
  onOpenEvidence: (recordId: string) => void;
}) {
  const { t } = useTranslation();

  const groups: EvidenceGroup[] = [];
  const byField = new Map<string, EvidenceGroup>();
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const issueId of issueIds) {
    // 同一个 id 在 `evidence_issue_ids` 里出现两次也必须只算一条（真实后端的聚合是按字段，
    // 不保证 id 去重；把重复 id 原样渲染回来就是这次报障的另一半）。
    if (seen.has(issueId)) continue;
    seen.add(issueId);
    const issue = issueIndex.get(issueId);
    if (issue === undefined) {
      unresolved.push(issueId);
      continue;
    }
    const existing = byField.get(issue.field_path);
    if (existing !== undefined) {
      existing.issues.push(issue);
      continue;
    }
    const group: EvidenceGroup = { fieldPath: issue.field_path, issues: [issue] };
    byField.set(issue.field_path, group);
    groups.push(group);
  }

  return (
    <Space size={4} wrap>
      {groups.map((group) => (
        <EvidenceGroupChip
          key={group.fieldPath}
          label={enumLabel(t, 'entity.fields', group.fieldPath)}
          issues={group.issues}
          onOpenEvidence={onOpenEvidence}
        />
      ))}
      {unresolved.map((issueId) => (
        <Tag key={issueId}>{issueId}</Tag>
      ))}
    </Space>
  );
}

/** 一个字段证据入口：单条直接下钻，多条用弹层列清单。 */
function EvidenceGroupChip({
  label,
  issues,
  onOpenEvidence,
}: {
  label: string;
  issues: FactCheckIssue[];
  onOpenEvidence: (recordId: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (issues.length === 1) {
    return (
      <Button size="small" type="link" onClick={() => onOpenEvidence(issues[0].record_id)}>
        {label}
      </Button>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomLeft"
      title={t('action.list.evidenceGroupTitle', { field: label, total: issues.length })}
      content={
        <div style={{ width: 340, maxHeight: 320, overflowY: 'auto' }}>
          {issues.map((issue) => (
            <Button
              key={issue.id}
              block
              type="text"
              style={{ height: 'auto', padding: '6px 8px', textAlign: 'left', whiteSpace: 'normal' }}
              onClick={() => {
                setOpen(false);
                onOpenEvidence(issue.record_id);
              }}
            >
              <Typography.Text ellipsis style={{ display: 'block', maxWidth: 320 }}>
                {issue.prompt_text}
              </Typography.Text>
              <Space size={4} style={{ marginTop: 2 }}>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {enumLabel(t, 'collection.engines', issue.engine)}
                </Tag>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {enumLabel(t, 'insight.kinds', issue.kind)}
                </Tag>
              </Space>
            </Button>
          ))}
        </div>
      }
    >
      <Button size="small" type="link">
        {t('action.list.evidenceGroup', { field: label, total: issues.length })}
      </Button>
    </Popover>
  );
}
