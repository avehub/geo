import { useState } from 'react';
import { Button, Card, Checkbox, Form, InputNumber, Space, Typography } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import type { GenerateOptions, Industry, IntentCategory } from '../api/types';
import { INTENT_VALUES } from '../api/types';
import { enumLabel } from '../i18n/enum-label';

export const DEFAULT_TARGET_COUNT = 80;
export const MIN_TARGET_COUNT = 60;

export interface GeneratePanelProps {
  /** 项目档案里的行业；加载中传 `null`，面板只显示生成参数，不显示行业行。 */
  industry: Industry | null;
  /** `industry === 'other'` 时用户自己填的行业名，优先于枚举标签。 */
  industryLabel?: string | null;
  loading?: boolean;
  onGenerate: (options: GenerateOptions) => void;
}

/**
 * 题库生成参数面板。
 *
 * 目标条数下限取 60：这是「样本充足」的门槛（见 `SampleSizeAlert`），
 * 低于它生成的题库只能给方向性结论，不如一开始就拦住。
 *
 * **行业不再让用户选**（2026-11-20 产品裁定）：生成题库必须跟随项目档案里的行业，
 * 否则「本地生活项目生成出 B2B 制造题库」这类错配会再次出现。这里只读展示当前行业，
 * 真正的行业选择在项目档案 / 新建项目向导里完成。
 *
 * 意图的**运行时清单**是 `api/types.ts` 的 `INTENT_VALUES`（语言中立的稳定 id）；
 * 标签查词典 `prompt.intents.<id>`，走 `src/i18n/enum-label.ts` 的 `enumLabel`，
 * 查不到回退 id 本身（照 `ProviderSelect` 的先例）。选项顺序 = 值清单顺序。
 */
export default function GeneratePanel({
  industry,
  industryLabel = null,
  loading = false,
  onGenerate,
}: GeneratePanelProps) {
  const { t } = useTranslation();
  const [targetCount, setTargetCount] = useState<number>(DEFAULT_TARGET_COUNT);
  const [intents, setIntents] = useState<IntentCategory[]>([...INTENT_VALUES]);
  const [repeatCount, setRepeatCount] = useState<number>(1);

  const industryText =
    industry === null
      ? null
      : industry === 'other' && industryLabel?.trim()
        ? industryLabel.trim()
        : enumLabel(t, 'project.industries', industry);

  return (
    <Card size="small" title={t('prompt.generate.title')} style={{ marginBottom: 16 }}>
      {industryText !== null ? (
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          {t('prompt.generate.industryHint', { industry: industryText })}
        </Typography.Paragraph>
      ) : null}
      <Form layout="inline" style={{ rowGap: 12 }}>
        <Form.Item label={t('prompt.generate.targetCount')}>
          <InputNumber
            min={MIN_TARGET_COUNT}
            max={200}
            value={targetCount}
            onChange={(value) => setTargetCount(typeof value === 'number' ? value : MIN_TARGET_COUNT)}
          />
        </Form.Item>
        <Form.Item label={t('prompt.generate.repeatCount')}>
          <InputNumber
            min={1}
            max={3}
            value={repeatCount}
            onChange={(value) => setRepeatCount(typeof value === 'number' ? value : 1)}
          />
        </Form.Item>
        <Form.Item label={t('prompt.generate.intents')} style={{ width: '100%' }}>
          <Checkbox.Group
            value={intents}
            onChange={(values) => setIntents(values as IntentCategory[])}
            options={INTENT_VALUES.map((value) => ({
              value,
              label: enumLabel(t, 'prompt.intents', value),
            }))}
          />
        </Form.Item>
        <Form.Item>
          <Space>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={loading}
              onClick={() =>
                onGenerate({
                  target_count: targetCount,
                  intents,
                  repeat_count: repeatCount,
                })
              }
            >
              {t('prompt.generate.submit')}
            </Button>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('prompt.generate.pipeline')}
            </Typography.Text>
          </Space>
        </Form.Item>
      </Form>
    </Card>
  );
}
