import type { ResourceBundle } from '../../resources';

/**
 * M3 multi-engine collection (en-US). Keys must match zh-CN exactly (`ResourceBundle['collection']`):
 * a missing or extra key fails `tsc -b` (R-G).
 *
 * 🔴 Enum labels mirror the stable ids verbatim; components look them up through
 * `src/i18n/enum-label.ts`, which falls back to the id itself (never to Chinese).
 */
const collection: ResourceBundle['collection'] = {
  title: 'Multi-engine Collection',
  subtitle: '7 engines x 3 channels, with full raw evidence retention',
  sampleOnly:
    'Demo data keeps only a few sample tasks and evidence records per round, not the full collection result.',
  staticNote:
    'Success rates, latency and token usage are preset static values in demo mode; the frontend does not recompute them.',

  board: {
    rounds: 'Collection rounds',
    usage: 'Usage board',
    start: 'Queue a round',
    open: 'View queue and evidence',
    empty: 'No collection rounds yet. Queue one to get started.',
    pendingResume: '{{count}} collection rounds are unfinished',
    pendingResumeHint:
      'To avoid reading the system keychain at startup, the app continues once a key is available in this session. You can also open Engine access now.',
  },

  round: {
    label: 'Round',
    promptSet: 'Prompt library',
    promptSetVersion: 'Prompt library version',
    engines: 'Engine scope',
    repeatCount: 'Repeat sampling',
    plannedQueries: 'Planned queries',
    completedQueries: 'Completed',
    failedQueries: 'Failed',
    successRate: 'Success rate',
    startedAt: 'Started at',
    finishedAt: 'Finished at',
    grade: 'Sample size grade',
    metricSpec: 'Metric spec',
    notes: 'Round notes',
    notStarted:
      'Queued and waiting to run. Demo mode does not call any engine, so this round stays in the queued state.',
    notStartedLive: 'Queued and waiting to run.',
    running: 'Collection is still running; the numbers below will keep changing.',
    repeatNote:
      'Key prompts were sampled {{times}} times, so ratio metrics should be read as a range rather than a single point.',
  },

  statuses: {
    queued: 'Queued',
    running: 'Running',
    succeeded: 'Succeeded',
    partial: 'Partially complete',
    failed: 'Failed',
  },

  taskStatuses: {
    queued: 'Queued',
    running: 'Running',
    succeeded: 'Succeeded',
    failed: 'Failed',
    skipped: 'Skipped',
  },

  engines: {
    doubao: 'Doubao',
    deepseek: 'DeepSeek',
    kimi: 'Kimi',
    qwen: 'Qwen',
    yuanbao: 'Tencent Yuanbao',
    baidu_ai: 'Baidu AI Search',
    metaso: 'Metaso Search',
  },

  channels: {
    official_api: 'Official API',
    browser_automation: 'Browser automation',
    gateway: 'Gateway aggregation',
  },

  failureReasons: {
    rate_limited: 'Rate limited',
    timeout: 'Timeout',
    blocked: 'Blocked',
    login_required: 'Login required',
    keychain_unavailable: 'Keychain read failed',
    keychain_timeout: 'Keychain read timed out',
    keychain_busy: 'Keychain busy',
    binary_replaced: 'App rebuilt, restart needed',
    empty_answer: 'Empty answer',
    transport: 'Transport error',
  },

  sourceTypes: {
    owned_page: 'Owned page',
    baike: 'Encyclopedia entry',
    news_media: 'News media',
    zhihu: 'Zhihu',
    xiaohongshu: 'Xiaohongshu',
    ecommerce: 'E-commerce platform',
    official_doc: 'Official document',
    forum: 'Forum',
    other: 'Other',
  },

  engineRuns: {
    title: 'Per-engine execution',
    engine: 'Engine',
    channel: 'Channel',
    model: 'Model version',
    planned: 'Planned',
    succeeded: 'Succeeded',
    failed: 'Failed',
    avgLatency: 'Average latency',
    promptTokens: 'Prompt tokens',
    completionTokens: 'Completion tokens',
    empty: 'No engine runs recorded for this round yet.',
    browserNote:
      'The browser automation channel has no token accounting, and its latency is markedly higher than the official API.',
  },

  tasks: {
    title: 'Task queue',
    prompt: 'Prompt',
    intent: 'Intent',
    engine: 'Engine',
    status: 'Status',
    attempt: 'Attempts',
    failureReason: 'Failure reason',
    finishedAt: 'Finished at',
    latency: 'Latency',
    retry: 'Retry',
    loginAndRetry: 'Sign in and retry',
    retryOk: 'Retry finished; the evidence record and its insight were stored',
    // A retry is not a success: while engine access is still missing the backend returns the
    // task as failed (attempt +1 only). The reason must ride along with this message.
    retryFailed: 'Retry finished, but the task is still failed: {{reason}}',
    retryUnavailable: 'Demo data has no preset retry outcome for this task',
    viewRecord: 'View evidence',
    // Bulk delete (`collection_task_delete`): queued / running tasks are rejected by the backend
    // and cannot be selected in the table either.
    deleteSelected: 'Delete selected ({{count}})',
    deleteConfirmTitle: 'Delete selected tasks',
    deleteConfirmContent:
      'This deletes {{count}} tasks and cannot be undone. Stored evidence and parsed insights stay in the evidence table. Queued or running tasks cannot be deleted.',
    deleteOk: 'Deleted {{count}} tasks',
    empty: 'No tasks in this round yet.',
  },

  records: {
    title: 'Raw evidence',
    prompt: 'Prompt',
    intent: 'Intent',
    engine: 'Engine',
    model: 'Model version',
    mentioned: 'This brand',
    mentionedYes: 'Mentioned',
    mentionedNo: 'Not mentioned',
    rank: 'Recommendation rank',
    sentiment: 'Sentiment',
    citations: 'Citations',
    collectedAt: 'Collected at',
    latency: 'Latency',
    status: 'Status',
    open: 'View evidence',
    empty: 'No evidence matches the current filters.',
    filterEngine: 'Engine',
    filterIntent: 'Intent',
    filterMentioned: 'Mentioned',
    filterStatus: 'Status',
    filterAll: 'All',
  },

  evidence: {
    title: 'Evidence detail',
    answer: 'Full answer',
    citations: 'Citations',
    domain: 'Cited domain',
    sourceType: 'Source type',
    screenshot: 'Page screenshot',
    screenshotAlt: 'Captured page screenshot',
    noScreenshotLive: 'This record has no screenshot.',
    noScreenshot:
      'Demo data contains no screenshots; the real backend stores a screenshot alongside each answer.',
    noCitations: 'This answer returned no citations.',
    model: 'Model version',
    channel: 'Collection channel',
    collectedAt: 'Collected at',
    latency: 'Latency',
    tokens: 'Token usage',
    repeatIndex: 'Sample {{index}}',
    failed: 'This task did not produce an answer',
  },

  usage: {
    title: 'Usage board',
    round: 'Round',
    queries: 'Queries',
    promptTokens: 'Prompt tokens',
    completionTokens: 'Completion tokens',
    totalTokens: 'Total tokens',
    totalQueries: 'Total queries',
    quotaQueries: 'Query hard quota',
    quotaTokens: 'Token hard quota',
    quotaNotSet: 'No quota set',
    quotaExceeded: 'The hard quota was exceeded, so collection was paused automatically.',
    quotaProgress: '{{used}} of {{quota}} used',
    empty: 'No usage data yet.',
    note: 'Cost estimation is out of MVP scope: this board tracks queries and tokens only.',
  },

  start: {
    title: 'Queue a round',
    promptSet: 'Prompt library',
    engines: 'Engine scope',
    repeatCount: 'Repeat sampling',
    label: 'Round name',
    labelPlaceholder: 'Leave empty to reuse the prompt library name',
    submit: 'Queue',
    queued: 'Queued: {{label}}',
    engineRequired: 'Select at least one engine',
    accessHint:
      'Selected engines must be set up first, otherwise their tasks fail with "Login required".',
    accessLink: 'View setup',
    accessWarning: 'Not set up yet: {{engines}}. You can still queue, but their tasks will fail.',
    demoNotice:
      'Demo mode sends no requests: the new round stays queued and its task list is empty.',
    liveNotice:
      'This calls the configured official keys for real: Kimi / Doubao / Qwen / Baidu use official search and answer over the results; DeepSeek borrows Kimi/Baidu search; Metaso uses official search plus your current chat model; Yuanbao opens local Chrome for you to sign in, then samples and captures a screenshot.',
  },

  access: {
    open: 'Engine access',
    title: 'Engine access',
    intro:
      'Set up each engine before collecting: API keys are stored only in this machine’s credential store; Tencent Yuanbao uses a browser sign-in that you complete yourself, with no automated login or CAPTCHA bypass.',
    requirement: 'Requirement',
    status: 'Status',
    ready: 'Ready',
    needsSetup: 'API key missing',
    unknown: 'Not checked',
    browserLogin: 'Browser sign-in',
    settingsHint:
      'Keys and sign-in state stay on this machine; a new machine or reinstall needs setup again. Metaso also needs the API key of the current model under Model providers.',
    openSettings: 'Open settings',
    fix: 'Set up',
    yuanbaoSteps:
      'Yuanbao has no public chat API: "Sign in to Yuanbao" opens a controlled Chrome window and waits for you to sign in by QR code (up to 3 minutes). The sign-in state stays on this machine and is reused by later rounds. For an existing failed task, "Sign in and retry" opens the same window.',
    yuanbaoLogin: 'Sign in to Yuanbao',
    yuanbaoLoginOpened:
      'The browser window is open — scan the QR code there. After signing in you can retry the failed task.',
    yuanbaoLoginHint:
      'This only opens the sign-in window and submits no prompt; the sign-in state stays on this machine.',
    loginFailedTitle: '{{failed}} tasks failed with "Login required"',
    loginFailedDesc:
      'These engines are not set up yet, or their key is no longer valid. Add or update the API key, or complete the browser sign-in, then retry the task — no need to queue the whole round again.',
    loginFailedEngines: 'Engines involved: {{engines}}',
    keychainFailedTitle: '{{count}} tasks failed with “keychain read failed”',
    keychainFailedDesc:
      'The Key is usually still in the keychain; this run simply could not read it — ' +
      'recompiling the app, or a cancelled or timed-out system authorization dialog, both cause it. ' +
      'Re-save the Key in Engine access to rebuild local authorization, or restart the app and retry. ' +
      'If the reason says "Keychain busy", no re-save is needed — wait for the previous system dialog and retry.',
    keychainFailedEngines: 'Engines involved: {{engines}}',
    notes: {
      doubao: 'Uses the Volcengine Ark (Doubao) API key; search and answers share the same key.',
      deepseek:
        'Uses the DeepSeek API key. DeepSeek has no official search API, so it borrows a configured Kimi or Baidu search key.',
      kimi: 'Uses the Kimi (Moonshot) API key.',
      qwen: 'Uses the Alibaba Cloud Bailian (Qwen) API key.',
      baidu_ai: 'Uses the Baidu Qianfan (ERNIE) API key.',
      metaso:
        'Metaso search is billed per query and needs its own search key; answers still use the current model under Model providers, whose key must also be configured.',
      yuanbao:
        'Yuanbao runs through browser automation: no API key, but you need to sign in by QR code in the local browser.',
    },
  },

  matrix: {
    title: 'Engine × intent coverage',
    note: 'Each cell is mentions / samples. Counts only; no scoring or ranking.',
    empty: 'No records to summarise in this round.',
    cell: '{{mentioned}} / {{total}}',

    rate: 'Mention rate',
    legend0: '0%',
    legendLow: '1–33%',
    legendMid: '34–66%',
    legendHigh: '67%+',
  },
};

export default collection;
