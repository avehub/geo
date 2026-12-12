import { useEffect } from 'react';
import { Alert, App, Form, Input, Modal, Radio, Typography } from 'antd';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import * as client from '../api/client';
import { describeIpcError } from '../api/errors';
import { INDUSTRY_VALUES, type Industry, type Language, type Project } from '../api/types';
import { enumLabel } from '../i18n/enum-label';

const MAX_BRAND_NAME_CHARS = 50;
const MAX_PROJECT_NAME_CHARS = 80;
const MAX_REGION_CHARS = 50;

interface EditFormValues {
  name: string;
  brand_name: string;
  website: string;
  region: string;
  language: Language;
  industry: Industry;
  industry_label: string;
}

function toFormValues(project: Project): EditFormValues {
  return {
    name: project.name,
    brand_name: project.brand_name,
    website: project.website ?? '',
    region: project.region,
    language: project.language,
    industry: project.industry,
    industry_label: project.industry_label ?? '',
  };
}

/**
 * 项目资料编辑弹窗（项目列表 / 项目概览共用）。
 *
 * 行业是 prompt 模板库的唯一真值源（2026-11-20 题库生成修正）：建项时的默认行业是
 * `b2b_manufacturing`，自动采集路径只带品牌与网址，因此必须给用户一个改行业的入口。
 * 本弹窗只走既有的 `project_update`，不新增命令；保存后同时失效项目列表与项目详情，
 * 让概览、题库生成等处立刻读到新行业。
 */
export default function ProjectEditModal({
  open,
  project,
  onClose,
  onSaved,
}: {
  open: boolean;
  project: Project | null;
  onClose: () => void;
  onSaved?: (project: Project) => void;
}) {
  const [form] = Form.useForm<EditFormValues>();
  const { message } = App.useApp();
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (open && project !== null) {
      form.setFieldsValue(toFormValues(project));
    }
  }, [open, project, form]);

  const mutation = useMutation({
    mutationFn: (next: Project) => client.projectUpdate(next),
    onSuccess: (saved) => {
      message.success(t('project.edit.saved', { name: saved.name }));
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['project-detail', saved.id] });
      onSaved?.(saved);
      onClose();
    },
  });

  if (project === null) return null;

  function onFinish(values: EditFormValues) {
    if (project === null) return;
    const website = values.website.trim();
    mutation.mutate({
      ...project,
      name: values.name.trim(),
      brand_name: values.brand_name.trim(),
      website: website === '' ? null : website,
      region: values.region.trim(),
      language: values.language,
      industry: values.industry,
      industry_label:
        values.industry === 'other' ? values.industry_label.trim() || null : null,
    });
  }

  return (
    <Modal
      open={open}
      width={640}
      title={t('project.edit.title')}
      okText={t('project.edit.save')}
      cancelText={t('common.cancel')}
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary" style={{ marginTop: 4, fontSize: 12 }}>
        {t('project.edit.description')}
      </Typography.Paragraph>

      {mutation.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('project.edit.failed')}
          description={describeIpcError(mutation.error, t)}
        />
      )}

      <Form<EditFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={onFinish}
      >
        <Form.Item
          name="name"
          label={t('project.wizard.projectName')}
          rules={[
            { required: true, whitespace: true, message: t('project.edit.nameRequired') },
            {
              max: MAX_PROJECT_NAME_CHARS,
              message: t('project.wizard.projectNameTooLong', { max: MAX_PROJECT_NAME_CHARS }),
            },
          ]}
        >
          <Input placeholder={t('project.wizard.projectNamePlaceholder')} allowClear />
        </Form.Item>

        <Form.Item
          name="brand_name"
          label={t('project.wizard.brandName')}
          rules={[
            { required: true, whitespace: true, message: t('project.edit.brandRequired') },
            {
              max: MAX_BRAND_NAME_CHARS,
              message: t('project.wizard.brandNameTooLong', { max: MAX_BRAND_NAME_CHARS }),
            },
          ]}
        >
          <Input placeholder={t('project.wizard.brandNamePlaceholder')} allowClear />
        </Form.Item>

        <Form.Item
          name="industry"
          label={t('project.wizard.industry')}
          extra={t('project.edit.industryHint')}
          rules={[{ required: true, message: t('project.edit.industryRequired') }]}
        >
          <Radio.Group
            optionType="button"
            style={{ display: 'flex', flexWrap: 'wrap', rowGap: 8 }}
            options={INDUSTRY_VALUES.map((value) => ({
              value,
              label: enumLabel(t, 'project.industries', value),
            }))}
          />
        </Form.Item>

        <Form.Item noStyle shouldUpdate={(prev, next) => prev.industry !== next.industry}>
          {({ getFieldValue }) =>
            getFieldValue('industry') === 'other' ? (
              <Form.Item name="industry_label" label={t('project.wizard.industryLabel')}>
                <Input placeholder={t('project.wizard.industryLabelPlaceholder')} allowClear />
              </Form.Item>
            ) : null
          }
        </Form.Item>

        <Form.Item
          name="region"
          label={t('project.wizard.region')}
          rules={[
            { required: true, whitespace: true, message: t('project.edit.regionRequired') },
            {
              max: MAX_REGION_CHARS,
              message: t('project.wizard.regionTooLong', { max: MAX_REGION_CHARS }),
            },
          ]}
        >
          <Input placeholder={t('project.wizard.regionPlaceholder')} allowClear />
        </Form.Item>

        <Form.Item name="language" label={t('project.wizard.language')}>
          <Radio.Group
            optionType="button"
            options={[
              { value: 'zh_cn' as Language, label: t('project.wizard.languageZhCn') },
              { value: 'en_us' as Language, label: t('project.wizard.languageEnUs') },
            ]}
          />
        </Form.Item>

        <Form.Item name="website" label={t('project.wizard.website')}>
          <Input placeholder={t('project.wizard.websitePlaceholder')} allowClear />
        </Form.Item>
      </Form>
    </Modal>
  );
}
