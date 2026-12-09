import { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowRight, BookOpen, Bot, CheckCircle2, FileText,
  Folders, FolderTree, GitBranch, Images, Inbox, Layers, List, MessageSquare, Plus, Puzzle, Sparkles,
} from 'lucide-react';
import type { AssistantTopic, ClassifyScope, JudgeBatch, JudgePlanInput, Meta, Overview as OverviewData, Taxonomy, UnitType } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { ArrowLink, Button } from '../../design/ui';
import { href } from '../../routes';
import { newTopic, openAssistant, selectTopic, useAssistant } from '../../shared/assistantStore';
import { number, shortDate } from '../../shared/format';
import { judgeKinds, judgeMoney, JudgePlanDialog } from '../../shared/JudgePlanDialog';
import { usePageUndo } from '../../shared/pageUndo';
import { PluginPanels } from '../../shared/PluginPanels';
import { buildCoreJumps, overviewPanels } from './modules';
import type { CoreJumpItem, ExtensionSurfaceInfo } from './modules';
import '../../shared/judge.css';

export type PendingCounts = { assets: number; docs: number; review: number; total: number };
export type HealthVitalState = 'fine' | 'caution' | 'danger' | 'scanning';

const scopes: ClassifyScope[] = ['assets', 'docs'];
const batchLabels: Record<JudgeBatch['state'], string> = {
  organizing: '正在建立資料夾', running: '正在判讀', paused: '判讀已暫停', applying: '正在放入分類', cancelling: '正在停止判讀',
  done: '判讀完成', cancelled: '判讀已取消', error: '判讀未完成',
};

const jumpIcons: Record<CoreJumpItem['id'], typeof Images> = {
  assets: Images, docs: BookOpen, tree: FolderTree, hygiene: Activity, git: GitBranch,
};

const ecgPaths: Record<HealthVitalState, string> = {
  fine: 'M0 20 L32 20 Q38 15 44 20 L56 20 L60 24 L66 5 L72 30 L77 20 L88 20 Q96 14 104 20 L160 20',
  caution: 'M0 20 L14 20 Q18 16 22 20 L29 20 L32 24 L37 7 L42 29 L46 20 L56 20 Q61 15 66 20 L84 20 Q88 16 92 20 L99 20 L102 24 L107 7 L112 29 L116 20 L126 20 Q131 15 136 20 L160 20',
  danger: 'M0 20 L8 20 L12 25 L17 4 L22 32 L27 20 L36 20 L40 24 L45 5 L50 31 L55 20 L66 20 L70 25 L75 4 L80 32 L85 20 L94 20 L98 24 L103 6 L108 30 L113 20 L124 20 L128 25 L133 4 L138 32 L143 20 L160 20',
  scanning: 'M0 20 L160 20',
};

export function evaluateHealthVital(health: OverviewData['health']): { state: HealthVitalState; label: string; summary: string } {
  if (health.hygiene_state === 'running' || health.hygiene_state === 'pending') {
    return { state: 'scanning', label: '掃描中', summary: '分析中' };
  }
  if (health.hygiene_state === 'error') {
    return { state: 'danger', label: '警戒', summary: '健檢未完成' };
  }
  const broken = health.broken_refs;
  const formats = health.format_mismatches;
  const dupes = health.duplicate_groups ?? 0;
  if (broken >= 20 || (broken > 0 && formats > 0)) {
    return { state: 'danger', label: '警戒', summary: broken > 0 ? `${number.format(broken)} 處斷鏈` : `${number.format(formats)} 格式異常` };
  }
  if (broken > 0 || formats > 0 || dupes > 0) {
    const first = broken > 0 ? `${number.format(broken)} 處斷鏈`
      : formats > 0 ? `${number.format(formats)} 格式異常`
        : `${number.format(dupes)} 組重複`;
    return { state: 'caution', label: '注意', summary: first };
  }
  return { state: 'fine', label: '健康', summary: '無異常' };
}

function HealthEcgMonitor({ health }: { health: OverviewData['health'] }) {
  const vital = evaluateHealthVital(health);
  const path = ecgPaths[vital.state];
  return <a className="ov-ecg" href={href('hygiene')} data-vital={vital.state} title={`健檢雷達：${vital.label}（${vital.summary}）`}
    aria-label={`專案健康狀態：${vital.label}，${vital.summary}`}>
    <span className="ov-ecg-status"><i aria-hidden="true" /><strong>{vital.label}</strong></span>
    <svg className="ov-ecg-wave" viewBox="0 0 160 36" preserveAspectRatio="none" aria-hidden="true">
      <path className="ov-ecg-base" d={path} pathLength={160} />
      <path className="ov-ecg-sweep" d={path} pathLength={160} />
    </svg>
  </a>;
}

export function CoreJumpStrip({ data, taxonomy }: { data: OverviewData; taxonomy: Taxonomy | null }) {
  const jumps = buildCoreJumps(data, taxonomy);
  return <nav className="ov-jumps" aria-label="核心工作區">
    {jumps.map(item => {
      const Icon = jumpIcons[item.id];
      return <a key={item.id} className="ov-jump-card" href={item.to} data-alert={item.accent || undefined}>
        <div className="ov-jump-head">
          <span className="ov-jump-icon"><Icon size={16} aria-hidden="true" /></span>
          <span className="ov-jump-label">{item.label}</span>
          <ArrowRight size={14} className="ov-jump-arrow" aria-hidden="true" />
        </div>
        <strong className="ov-jump-metric">{item.metric}</strong>
        <span className="ov-jump-detail">{item.detail}</span>
      </a>;
    })}
  </nav>;
}

export interface JudgingModuleProps {
  meta: Meta;
  taxonomy: Taxonomy | null;
  batch: JudgeBatch | null;
  batchError: string;
  canUndo: boolean;
  undone: string | null;
  retry: () => void;
  undoBatch: (batch: JudgeBatch) => Promise<void>;
}

export function JudgingModule({
  meta, taxonomy, batch, batchError, canUndo, undone, retry, undoBatch,
}: JudgingModuleProps) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const [work, setWork] = useState<JudgePlanInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [undoneStage, setUndoneStage] = useState<{ id: string; stage: 'placed' | 'folders' } | null>(null);
  const active = !!batch && ['organizing', 'running', 'cancelling', 'applying', 'paused'].includes(batch.state);
  const indeterminate = !!batch && ['organizing', 'applying', 'cancelling'].includes(batch.state);
  const hasPlacements = !!batch && (batch.placed > 0 || batch.disputed > 0);
  const batchUndone = !!batch && undone === batch.id;
  const undoStage: 'placed' | 'folders' = batchUndone || !hasPlacements ? 'folders' : 'placed';
  const undoLabel = undoStage === 'placed' ? '復原放入' : '刪除自動建立的資料夾';
  const runUndo = (target: JudgeBatch) => {
    setUndoneStage({ id: target.id, stage: undoStage });
    return undoBatch(target);
  };
  const undo = usePageUndo(canUndo ? batch : null, canUndo, () => { if (batch) void runUndo(batch); }, canUndo ? undoLabel : null);

  if (!canClassify) return null;
  const assetUnjudged = taxonomy?.counts.assets.unjudged ?? 0;
  const docUnjudged = taxonomy?.counts.docs.unjudged ?? 0;
  const unjudged = assetUnjudged + docUnjudged;
  const disputed = (taxonomy?.counts.assets.disputed ?? 0) + (taxonomy?.counts.docs.disputed ?? 0);
  const batchKinds = taxonomy ? scopes.filter(kind => (taxonomy[kind].length > 0 || meta.judging.draft_taxonomy) && taxonomy.counts[kind].unjudged > 0) : [];

  async function update(action: 'cancel' | 'resume') {
    if (!batch || busy) return;
    setMessage(''); setBusy(true);
    try {
      await (action === 'resume' ? api.resumeJudgeBatch(batch.id) : api.cancelJudgeBatch(batch.id));
    } catch (failure) {
      setMessage(errorMessage(failure)); retry();
    } finally {
      setBusy(false);
    }
  }

  const breakdown = scopes.filter(kind => (kind === 'assets' ? assetUnjudged : docUnjudged) > 0)
    .map(kind => `${judgeKinds[kind]} ${number.format(kind === 'assets' ? assetUnjudged : docUnjudged)}`)
    .join(' · ');

  const dialog = work && <JudgePlanDialog input={work} close={() => setWork(null)} done={() => setWork(null)} />;

  const batchHeading = !batch ? ''
    : active || batch.state === 'error' ? batchLabels[batch.state]
      : batchUndone
        ? (canUndo ? '已收回放好的檔案'
          : !batchError && undoneStage?.id === batch.id && undoneStage.stage === 'folders' ? '已刪除自動建立的資料夾' : '已收回放好的檔案')
        : batch.state === 'cancelled' && !hasPlacements
          ? (canUndo ? '已建立資料夾（已取消）' : '判讀已取消')
          : `已放入 ${number.format(batch.placed)} 個檔案${batch.state === 'cancelled' ? '（已取消）' : ''}`;

  const batchStatus = batch && <div className="ov-judge-batch">
    <div className="ov-judge-batch-head">
      <strong role="status">{batchHeading}</strong>
      <div className="ov-judge-batch-actions">
        {active && <Button className="quiet" disabled={busy || !['organizing', 'running', 'paused'].includes(batch.state)} onClick={() => void update('cancel')}>取消</Button>}
        {batch.state === 'paused' && <Button className="primary" disabled={busy} onClick={() => void update('resume')}>繼續</Button>}
        {!active && canUndo && <Button className="quiet" disabled={!undo.active} onClick={() => void runUndo(batch)}>{undoLabel}</Button>}
      </div>
    </div>
    {active && (indeterminate
      ? <progress className="ov-judge-progress" aria-label="判讀進度" />
      : <progress className="ov-judge-progress" aria-label="判讀進度" value={batch.done} max={batch.total || 1} />)}
    <small className="ov-judge-meta">
      {batch.state === 'organizing'
        ? `共 ${number.format(batch.total)} 個檔案${batch.max_usd != null ? ` · 上限 ${judgeMoney(batch.max_usd)}` : ''}`
        : `${number.format(batch.done)}／${number.format(batch.total)} · 已放入 ${number.format(batch.agreed)} · 待決定 ${number.format(batch.disputed)} · 已花 ${judgeMoney(batch.cost_usd)}${batch.max_usd != null ? `／上限 ${judgeMoney(batch.max_usd)}` : ''}`}
    </small>
    {batch.error && <p className="judge-warning">{batch.error}</p>}
  </div>;

  const showControls = (!active && batchKinds.length > 0) || disputed > 0;

  return <section className="ov-mod ov-mod-judge" aria-labelledby="ov-judge-title">
    <header className="ov-mod-head">
      <h2 id="ov-judge-title"><Sparkles size={16} aria-hidden="true" />{meta.judging.label ?? '檔案判讀'}</h2>
      <span className="ov-source-tag" data-source="plugin">工作台</span>
    </header>
    <div className="ov-judge-summary">
      {unjudged > 0 ? <div className="ov-judge-figure">
        <strong>{number.format(unjudged)}</strong>
        <span>個未分類檔案{breakdown ? ` · ${breakdown}` : ''}</span>
      </div> : <p className="ov-mod-calm"><CheckCircle2 size={14} aria-hidden="true" />無未分類檔案</p>}
    </div>
    {showControls && <div className="ov-judge-controls">
      {!active && batchKinds.length > 0 && <Button className="ov-judge-cta"
        onClick={() => { setMessage(''); setWork({ work: 'classify', kinds: batchKinds }); }}>
        <Sparkles size={14} aria-hidden="true" />送去判讀 · {number.format(batchKinds.reduce((sum, kind) => sum + (taxonomy?.counts[kind].unjudged ?? 0), 0))}
      </Button>}
      {disputed > 0 && <a className="button quiet" href={href('inbox', { queue: 'disputes' })}>待決定 {number.format(disputed)}<ArrowRight size={14} aria-hidden="true" /></a>}
    </div>}
    {batchStatus}
    {batchError && <div className="ov-inline-error"><p className="judge-warning">{batchError}</p><Button className="quiet" onClick={retry}>重試</Button></div>}
    {message && <p className="judge-warning" role="status">{message}</p>}
    {dialog}
  </section>;
}

export function UnitsModule({ unitTypes }: { unitTypes: readonly UnitType[] }) {
  if (!unitTypes.length) return null;
  const primary = unitTypes[0];
  const activeGroup = primary.groups.find(g => g.id === 'active') ?? primary.groups.find(g => g.units.length > 0);
  const summaryGroups = primary.groups.filter(g => g.units.length > 0).slice(0, 3);
  const topUnits = (activeGroup?.units ?? []).slice(0, 3);
  return <section className="ov-mod ov-mod-units" aria-labelledby="ov-units-title">
    <header className="ov-mod-head">
      <h2 id="ov-units-title"><Folders size={16} aria-hidden="true" />{primary.label}</h2>
      <div className="ov-mod-head-end">
        <span className="ov-source-tag" data-source="pack">工作台</span>
        <ArrowLink to={href('units', { type: primary.id })}>全部{primary.label}</ArrowLink>
      </div>
    </header>
    {summaryGroups.length > 0 && <div className="ov-unit-pills">
      {summaryGroups.map(group => <a key={group.id} className="ov-unit-pill" href={href('units', { type: primary.id, group: group.id })}>
        <span>{group.label}</span><b>{number.format(group.units.length)}</b>
      </a>)}
    </div>}
    {topUnits.length > 0 ? <ul className="ov-unit-list">
      {topUnits.map(unit => <li key={unit.id}>
        <a href={href('units', { type: primary.id, id: unit.id })} title={unit.title}>
          <span className="ov-unit-name">{unit.title}</span>
          <small>{number.format(unit.files)} 檔</small>
        </a>
      </li>)}
    </ul> : <p className="ov-mod-calm">無進行中的{primary.label}</p>}
  </section>;
}

function formatTopicTime(epochSeconds: number) {
  const ms = epochSeconds > 1e12 ? epochSeconds : epochSeconds * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return shortDate.format(date);
}

export function AssistantModule({ meta }: { meta: Meta }) {
  const store = useAssistant();
  const [fetched, setFetched] = useState<AssistantTopic[] | null>(null);
  const [failed, setFailed] = useState(false);
  const activePluginIds = useMemo(() => new Set(meta.assistants.map(item => item.plugin)), [meta.assistants]);
  const hasAssistants = meta.assistants.length > 0;

  useEffect(() => {
    if (!hasAssistants) return;
    const controller = new AbortController();
    void api.assistantTopics(controller.signal).then(list => {
      if (!controller.signal.aborted) { setFetched(list); setFailed(false); }
    }, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [hasAssistants, meta.repo_root, meta.project_session]);

  if (!hasAssistants) return null;
  const primary = meta.assistants[0];
  const merged = store.topics.length > 0 ? store.topics : (fetched ?? []);
  const recent = merged
    .filter(topic => activePluginIds.has(topic.plugin))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 4);

  function resumeTopic(id: string) {
    openAssistant();
    void selectTopic(id);
  }

  function startNewTopic() {
    newTopic();
    openAssistant();
  }

  return <section className="ov-mod ov-mod-assistant" aria-labelledby="ov-assistant-title">
    <header className="ov-mod-head">
      <h2 id="ov-assistant-title"><Bot size={16} aria-hidden="true" />{primary.label}</h2>
      <div className="ov-mod-head-end">
        <span className="ov-source-tag" data-source="plugin">工作台</span>
        <button type="button" className="bd2-quiet ov-topic-new" onClick={startNewTopic}>
          <Plus size={14} aria-hidden="true" />新對話
        </button>
      </div>
    </header>
    {recent.length > 0 ? <ul className="ov-topic-list" aria-label="最近對話記錄">
      {recent.map(topic => <li key={topic.id}>
        <button type="button" className="ov-topic-row" onClick={() => resumeTopic(topic.id)} title={topic.title}>
          <MessageSquare size={14} aria-hidden="true" />
          <span className="ov-topic-title">{topic.title || '未命名對話'}</span>
          <time className="ov-topic-time">{formatTopicTime(topic.updated)}</time>
        </button>
      </li>)}
    </ul> : <div className="ov-assistant-empty">
      <p className="ov-mod-calm">{failed ? '無法讀取對話記錄' : fetched === null ? '讀取最近對話…' : '無最近對話'}</p>
      {fetched !== null && <button type="button" className="bd2-quiet ov-topic-start" onClick={startNewTopic}>開始對話<ArrowRight size={14} aria-hidden="true" /></button>}
    </div>}
  </section>;
}

export function OverviewPanelModule({ meta }: { meta: Meta }) {
  const panels = overviewPanels(meta);
  if (!panels.length) return null;
  return <section className="ov-mod ov-mod-panels" aria-labelledby="ov-panels-title">
    <header className="ov-mod-head">
      <h2 id="ov-panels-title"><Puzzle size={16} aria-hidden="true" />{panels.length === 1 ? panels[0].title : '外掛元件'}</h2>
      <span className="ov-source-tag" data-source="plugin">元件</span>
    </header>
    <PluginPanels path="" mount="overview" />
  </section>;
}

const inboxQueues = [
  { key: 'assets', scope: 'assets', title: '素材分類建議', unit: '組', icon: Images },
  { key: 'docs', scope: 'docs', title: '文件分類建議', unit: '份', icon: FileText },
  { key: 'review', scope: 'assets', title: '待審閱素材', unit: '件', icon: List },
] as const;

export function InboxModule({ counts, taxonomy, failed }: {
  counts: PendingCounts | null; taxonomy: Taxonomy | null; failed: boolean;
}) {
  const queues = inboxQueues.filter(queue => !taxonomy || taxonomy.counts[queue.scope].total > 0);
  const unsorted = taxonomy ? taxonomy.counts.assets.none + taxonomy.counts.docs.none : 0;
  const bare = (key: typeof inboxQueues[number]['key']) => key !== 'review' && !!taxonomy && !taxonomy[key].length;
  const totalBadge = counts ? counts.total > 0 ? `${number.format(counts.total)} 筆` : unsorted > 0 ? `${number.format(unsorted)} 未分類` : '無待辦' : null;
  return <section className="ov-mod ov-mod-inbox" aria-labelledby="ov-inbox-title">
    <header className="ov-mod-head">
      <h2 id="ov-inbox-title"><Inbox size={16} aria-hidden="true" />待你確認{totalBadge && <small className="ov-head-count">{totalBadge}</small>}</h2>
      <div className="ov-mod-head-end">
        <span className="ov-source-tag" data-source="core">核心</span>
        <ArrowLink to={href('inbox')}>收件匣</ArrowLink>
      </div>
    </header>
    {!counts && <p className="ov-mod-calm">{failed ? '無法取得待辦數量' : '讀取待辦數量…'}</p>}
    <ul className="ov-row-list">
      {queues.map(({ key, title, unit, icon: Icon }) => <li key={key}>
        <a href={href('inbox', { queue: key })} data-pending={!!counts?.[key]}>
          <Icon size={14} aria-hidden="true" />
          <strong>{title}</strong>
          <small>{counts ? counts[key] ? `${number.format(counts[key])} ${unit}` : bare(key) ? '尚未建分類' : '0' : '查看'}</small>
          <ArrowRight size={14} aria-hidden="true" />
        </a>
      </li>)}
    </ul>
  </section>;
}

export function PulseModule({ health, git }: {
  health: OverviewData['health']; git: OverviewData['git'];
}) {
  const vital = evaluateHealthVital(health);
  const maintenance = [
    { title: '失效連結', value: health.broken_refs ? number.format(health.broken_refs) : '0', unit: health.broken_refs ? '處' : '', tone: health.broken_refs >= 20 ? 'danger' : health.broken_refs > 0 ? 'caution' : undefined, to: href('hygiene', { section: 'broken' }) },
    { title: '格式異常', value: health.format_mismatches ? number.format(health.format_mismatches) : '0', unit: health.format_mismatches ? '檔' : '', tone: health.format_mismatches > 0 ? 'caution' : undefined, to: href('hygiene', { section: 'formats' }) },
    { title: '重複檔案', value: health.duplicate_groups === null ? health.hygiene_state === 'error' ? '—' : '…' : number.format(health.duplicate_groups), unit: health.duplicate_groups ? '組' : '', tone: (health.duplicate_groups ?? 0) > 0 ? 'caution' : undefined, to: href('hygiene', { section: 'duplicates' }) },
  ];
  return <section className="ov-mod ov-mod-pulse" data-vital={vital.state} aria-labelledby="ov-pulse-title">
    <header className="ov-mod-head">
      <h2 id="ov-pulse-title"><Activity size={16} aria-hidden="true" />健康與變更</h2>
      <div className="ov-mod-head-end">
        <span className="ov-source-tag" data-source="core">核心</span>
        <ArrowLink to={href('cleanup')}>清理與回收</ArrowLink>
      </div>
    </header>
    <div className="ov-pulse-body">
      <HealthEcgMonitor health={health} />
      <ul className="ov-pulse-tiles">
        {maintenance.map(item => <li key={item.to}>
          <a href={item.to} data-tone={item.tone}>
            <span className="ov-pulse-tile-label">{item.title}</span>
            <strong className="ov-pulse-tile-val">{item.value}{item.unit && <small>{item.unit}</small>}</strong>
          </a>
        </li>)}
      </ul>
    </div>
    {git && <div className="ov-pulse-git">
      <GitBranch size={14} aria-hidden="true" />
      {git.head && <a className="ov-git-commit" href={href('git', { sha: git.head.sha })} title={git.head.subject}>{git.head.subject || git.head.short}</a>}
      <a className="ov-git-dirty" href={href('git', { worktree: 1 })}>
        {git.changed || git.untracked ? `${number.format(git.changed + git.untracked)} 檔未提交` : '工作樹乾淨'}
      </a>
    </div>}
  </section>;
}

export function ExtensionsStrip({ items }: { items: readonly ExtensionSurfaceInfo[] }) {
  if (!items.length) return null;
  const visible = items.filter(item => item.showsOnOverview);
  const headless = items.filter(item => !item.showsOnOverview);
  return <div className="ov-ext-strip" aria-label="已啟用外掛與規則包">
    {visible.length > 0 && <>
      <span className="ov-ext-label"><Puzzle size={14} aria-hidden="true" />總覽掛載</span>
      <ul className="ov-ext-pills">
        {visible.map(item => <li key={item.id} data-kind={item.source}>
          {item.source === 'pack' ? <Layers size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
          <span>{item.label}</span>
        </li>)}
      </ul>
    </>}
    {headless.length > 0 && <span className="ov-ext-headless" title={headless.map(item => item.label).join('、')}>
      背景規則 {number.format(headless.length)}
    </span>}
    <a className="ov-ext-manage" href={href('settings')}>管理外掛<ArrowRight size={14} aria-hidden="true" /></a>
  </div>;
}
