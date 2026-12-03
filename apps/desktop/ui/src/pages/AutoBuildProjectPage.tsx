/**
 * 填网址自动采集屏（Plan B Task 7 · spec §7 / DR-36）。
 *
 * # 链路：先建后抽，两条**既有**命令，不加新契约
 * ```
 * 填网址 → project_create → entity_card_autobuild → project_update（回填项目名）→ /projects/:id/entity-card
 * ```
 * DR-36 的裁定就是"不改命令签名"：真后端没有"只给一个网址就建项"的命令，这一屏是
 * demo 侧把两条既有命令**组合**出来的（差异登记见台账 E-49）。
 *
 * # 🔴 开跑前先确认模型可用
 * `entity_card_autobuild` 要调模型把网页正文抽成实体卡。真后端在没 Key / 配置不全时会
 * **静默降级**成建项资料（FR-M1-2），用户只会看到一堆「待确认」字段，不知道是模型没配。
 * 因此桌面端在开跑前读一次 `settings_get` + `secret_status`：配置没就绪就提示先去设置，
 * 用户可以「去配置模型」，也可以明确选择「仍然继续」走降级路径。
 * demo 运行时没有真实模型调用，跳过这一步。
 *
 * # 🔴 三段进度是**演出**，不是状态机的副产品
 * `抓取中` → `抽取中` → `完成 N% 字段`。真后端抓一个站要几十秒，所以"等待形态"本身就是
 * 这轮要验收的东西；demo 里两条命令几十毫秒就回来了，一步跳完等于把要验收的东西跳掉了。
 * 于是每段给一个**最短停留**（`STAGE_MIN_MS`），与命令的真实耗时取较晚者。
 *
 * # 🔴 抽取失败要**回滚**刚建的项目
 * 先建后抽的代价：域名非法时项目已经落库了。不删掉，每试一次错网址就在清单里留一个空壳
 * （`project_delete` 是既有命令，回滚失败也不许盖住原始错误）。
 *
 * # 项目名先用 host 占位，抽取成功后回填
 * `project_create` 的草稿必须有品牌名，而这一刻我们只有网址 ⇒ 先用 host（ASCII 数据，
 * 不是文案）。抽到的 `standard_name` 回来后用它回填，否则左侧清单里躺着一条叫
 * `demo-brand.example.com` 的项目。真后端由抓取结果命名，这一步在 demo 里显式做。
 */
import { useState } from 'react';
import { Alert, App, Button, Card, Input, Space, Steps, Typography } from 'antd';
import { ArrowLeftOutlined, SettingOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import PageHeader from '../components/ui/PageHeader';

import * as client from '../api/client';
import { IpcRequestError } from '../api/client';
import { runtime } from '../api/runtime';
import { describeIpcError } from '../api/errors';
import { modelSetupIssue, type ModelSetupIssue } from '../api/model-access';
import { toProjectDraft } from '../store/wizard-draft';

/** 进度阶段。`idle` 是没有开跑（也是失败后回落的态），不是一个可见的段。 */
type Stage = 'idle' | 'crawling' | 'extracting' | 'done';

/** 每段最短停留：真后端抓取要几十秒，demo 里也不能一闪而过（见头注释）。 */
const STAGE_MIN_MS = 240;
/** 「完成 N% 字段」的停留：不留这一下，第三段就只是个来不及读的闪屏。 */
const DONE_LINGER_MS = 360;

function dwell(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 从网址里取出 host 当临时品牌名。
 *
 * 🔴 刻意**不做**任何合法性判断：域名校验是后端的职责（`assertDemoDomain` 镜像
 * `crates/geo-domain/src/asset.rs:102-118`），前端再实现一份就是第二套真相——
 * 两套判断不一致时，用户看到的是"前端放行了、后端拒了"。这里只负责给个不难看的占位名，
 * 解析不出来就原样用输入串。
 */
function brandNameFromUrl(raw: string): string {
  const normalized = raw.includes('://') ? raw : `https://${raw}`;
  try {
    const host = new URL(normalized).hostname;
    return host === '' ? raw : host;
  } catch {
    return raw;
  }
}

/**
 * 读一次当前模型配置，返回第一个阻断原因；读不到就当「未知」放行。
 *
 * 放行的理由与后端一致：自动建档在模型不可用时仍会降级建卡，不该因为一次钥匙串读取失败
 * 就把用户挡在功能外。真正的失败会在 `entity_card_autobuild` 返回后照常处理。
 */
async function currentModelIssue(): Promise<ModelSetupIssue | null> {
  try {
    const settings = await client.settingsGet();
    const status = await client.secretStatus(settings.model.provider);
    return modelSetupIssue(settings, status.configured);
  } catch {
    return null;
  }
}

export default function AutoBuildProjectPage() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [url, setUrl] = useState('');
  const [stage, setStage] = useState<Stage>('idle');
  const [percent, setPercent] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [modelIssue, setModelIssue] = useState<ModelSetupIssue | null>(null);
  const [checkingModel, setCheckingModel] = useState(false);

  const busy = stage !== 'idle' || checkingModel;

  async function run(value: string) {
    setLocalError(null);
    setStage('crawling');
    let createdId: string | null = null;

    try {
      const [project] = await Promise.all([
        client.projectCreate(
          toProjectDraft({ brand_name: brandNameFromUrl(value), website: value }),
        ),
        dwell(STAGE_MIN_MS),
      ]);
      createdId = project.id;

      setStage('extracting');
      const [card] = await Promise.all([
        client.entityCardAutobuild(project.id, value),
        dwell(STAGE_MIN_MS),
      ]);

      const standardName = card.fields.standard_name.trim();
      if (standardName !== '') {
        await client.projectUpdate({
          ...project,
          name: standardName,
          brand_name: standardName,
        });
      }
      // 左侧栏的项目清单与「全部项目」那张表共用 `['projects', …]` 前缀 ⇒ 一次失效两处都刷新。
      void queryClient.invalidateQueries({ queryKey: ['projects'] });

      setPercent(Math.round(card.completeness * 100));
      setStage('done');
      await dwell(DONE_LINGER_MS);
      navigate(`/projects/${project.id}/entity-card`);
    } catch (error) {
      if (createdId !== null) {
        // 回滚：抽取失败时项目已经建出来了，留着就是一个空壳（见头注释）。
        // 回滚自己再失败也不许盖住原始错误——用户要看到的是"网址不对"，不是"删不掉"。
        try {
          await client.projectDelete(createdId);
          void queryClient.invalidateQueries({ queryKey: ['projects'] });
        } catch {
          /* 留在这一步的错误就是用户要看到的那一条 */
        }
      }
      setStage('idle');
      // 与 `ProjectWizardPage` 同一口径（裁定 B-5）：`IpcRequestError` 走词典渲染，
      // 另一支不许降级成 `common.unknownError`——「请检查网址后重试」才是可操作提示。
      const text =
        error instanceof IpcRequestError
          ? describeIpcError(error, t)
          : t('project.autobuild.failed');
      setLocalError(text);
      message.error(text);
    }
  }

  async function start() {
    const value = url.trim();
    // 空网址就地拦下：不发任何 IPC（判据在 `AutoBuildProjectPage.test.tsx` ①）。
    if (value === '') {
      setLocalError(t('project.autobuild.emptyUrl'));
      return;
    }

    setLocalError(null);
    setModelIssue(null);

    // demo 不调模型：这条预检只在桌面端有意义（见头注释）。
    if (runtime === 'tauri') {
      setCheckingModel(true);
      try {
        const issue = await currentModelIssue();
        if (issue !== null) {
          setModelIssue(issue);
          return;
        }
      } finally {
        setCheckingModel(false);
      }
    }

    await run(value);
  }

  /**
   * 「仍然继续」：跳过模型提醒走降级路径，但仍要重新验一次网址——
   * 提醒浮出后用户可以继续编辑输入框，空串不该被直接送去建项。
   */
  function continueWithoutModel() {
    const value = url.trim();
    setModelIssue(null);
    if (value === '') {
      setLocalError(t('project.autobuild.emptyUrl'));
      return;
    }
    void run(value);
  }

  const stepIndex = stage === 'crawling' ? 0 : stage === 'extracting' ? 1 : 2;
  const stepStatus = stage === 'done' ? 'finish' : busy ? 'process' : 'wait';
  const stageText =
    stage === 'crawling'
      ? t('project.autobuild.stageCrawling')
      : stage === 'extracting'
        ? t('project.autobuild.stageExtracting')
        : stage === 'done'
          ? t('project.autobuild.stageDone', { percent })
          : null;

  return (
    <div style={{ maxWidth: 720 }}>
      <PageHeader title={t('project.autobuild.title')} />

      <Card size="small">
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <div>
            <Typography.Text strong>{t('project.autobuild.urlLabel')}</Typography.Text>
            <Space.Compact style={{ width: '100%', maxWidth: 520, marginTop: 4 }}>
              <Input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onPressEnter={() => void start()}
                placeholder={t('project.autobuild.urlPlaceholder')}
                disabled={busy}
                allowClear
              />
              <Button
                type="primary"
                // 🔴 `aria-hidden`：装饰性图标默认带 `role="img" aria-label="thunderbolt"`，
                // 会把可访问名变成「thunderbolt 开始采集」——读屏念出来是噪音，测试也点不中。
                icon={<ThunderboltOutlined aria-hidden />}
                loading={busy}
                onClick={() => void start()}
              >
                {t('project.autobuild.start')}
              </Button>
            </Space.Compact>
            {runtime === 'tauri' ? (
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4, marginBottom: 0 }}>
                {t('project.autobuild.urlExtraLive')}
              </Typography.Paragraph>
            ) : null}
          </div>

          {modelIssue !== null ? (
            <Alert
              type="warning"
              showIcon
              message={t('project.autobuild.modelRequired')}
              description={
                <Space direction="vertical" size={2}>
                  <span>{t('project.autobuild.modelRequiredHint')}</span>
                  <span>{t(`project.autobuild.modelIssue.${modelIssue}`)}</span>
                </Space>
              }
              action={
                <Space direction="vertical" size={8}>
                  <Button
                    type="primary"
                    size="small"
                    icon={<SettingOutlined aria-hidden />}
                    onClick={() => navigate('/settings/models')}
                  >
                    {t('project.autobuild.goConfigureModel')}
                  </Button>
                  <Button size="small" onClick={continueWithoutModel}>
                    {t('project.autobuild.continueWithoutModel')}
                  </Button>
                </Space>
              }
            />
          ) : null}

          <Steps
            size="small"
            current={stepIndex}
            status={stepStatus}
            items={[
              { title: t('project.autobuild.stepCrawl') },
              { title: t('project.autobuild.stepExtract') },
              { title: t('project.autobuild.stepConfirm') },
            ]}
          />

          {stageText !== null && <Alert type="info" showIcon message={stageText} />}
          {localError !== null && <Alert type="error" showIcon message={localError} />}

          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('project.autobuild.confirmHint')}
          </Typography.Text>

          <Space size={8}>
            <Button
              icon={<ArrowLeftOutlined aria-hidden />}
              disabled={busy}
              onClick={() => navigate('/projects/new')}
            >
              {t('project.autobuild.backToModes')}
            </Button>
          </Space>
        </Space>
      </Card>
    </div>
  );
}
