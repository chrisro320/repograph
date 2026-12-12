import { t, number, shortDate, locale, conjunction } from '../../i18n';
import { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowRight, BookOpen, Bot, CheckCircle2, FileText,
  Folders, FolderTree, Images, Inbox, Layers, List, MessageSquare, Plus, Puzzle, Scale, Sparkles,
} from 'lucide-react';
import type { AssistantTopic, ClassifyScope, JudgeBatch, Meta, Overview as OverviewData, Taxonomy, UnitType } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { ArrowLink, Button } from '../../design/ui';
import { href } from '../../routes';
import { newTopic, openAssistant, selectTopic, useAssistant } from '../../shared/assistantStore';
import { judgeKinds, useJudgeStart } from '../../shared/judgeStart';
import { usePageUndo } from '../../shared/pageUndo';
import { PluginPanels } from '../../shared/PluginPanels';
import { buildCoreJumps, overviewPanels } from './modules';
import type { CoreJumpItem, ExtensionSurfaceInfo } from './modules';
import '../../shared/judge.css';
import { CardIllustration, DestinationArt, SortingArt, UnitDistribution } from './CardArt';

export type PendingCounts = { assets: number; docs: number; review: number; total: number };
export type HealthVitalState = 'fine' | 'caution' | 'danger' | 'scanning';

const scopes: ClassifyScope[] = ['assets', 'docs'];
const batchLabels: Record<JudgeBatch['state'], string> = {
  organizing: t.overview.creatingFolders, running: t.overview.classifying, paused: t.overview.classificationPaused, applying: t.overview.placingCategories, cancelling: t.overview.stoppingClassification,
  done: t.overview.classificationDone, cancelled: t.overview.classificationCancelled, error: t.overview.classificationIncomplete,
};

const jumpIcons: Record<CoreJumpItem['id'], typeof Images> = {
  assets: Images, docs: BookOpen, tree: FolderTree,
};

const ecgPaths: Record<HealthVitalState, string> = {
  fine: 'M0 20 L32 20 Q38 15 44 20 L56 20 L60 24 L66 5 L72 30 L77 20 L88 20 Q96 14 104 20 L160 20',
  caution: 'M0 20 L14 20 Q18 16 22 20 L29 20 L32 24 L37 7 L42 29 L46 20 L56 20 Q61 15 66 20 L84 20 Q88 16 92 20 L99 20 L102 24 L107 7 L112 29 L116 20 L126 20 Q131 15 136 20 L160 20',
  danger: 'M0 20 L8 20 L12 25 L17 4 L22 32 L27 20 L36 20 L40 24 L45 5 L50 31 L55 20 L66 20 L70 25 L75 4 L80 32 L85 20 L94 20 L98 24 L103 6 L108 30 L113 20 L124 20 L128 25 L133 4 L138 32 L143 20 L160 20',
  scanning: 'M0 20 L160 20',
};

export function evaluateHealthVital(health: OverviewData['health']): { state: HealthVitalState; label: string; summary: string } {
  if (health.hygiene_state === 'running' || health.hygiene_state === 'pending') {
    return { state: 'scanning', label: t.overview.scanning, summary: t.overview.analyzing };
  }
  if (health.hygiene_state === 'error') {
    return { state: 'danger', label: t.overview.critical, summary: t.overview.healthIncomplete };
  }
  const broken = health.broken_refs;
  const formats = health.format_mismatches;
  const dupes = health.duplicate_groups ?? 0;
  if (broken >= 20 || (broken > 0 && formats > 0)) {
    return { state: 'danger', label: t.overview.critical, summary: broken > 0 ? t.overview.brokenCount(broken) : t.overview.formatCount(formats) };
  }
  if (broken > 0 || formats > 0 || dupes > 0) {
    const first = broken > 0 ? t.overview.brokenCount(broken)
      : formats > 0 ? t.overview.formatCount(formats)
        : t.overview.duplicateCount(dupes);
    return { state: 'caution', label: t.overview.caution, summary: first };
  }
  return { state: 'fine', label: t.overview.healthy, summary: t.overview.noIssues };
}

function EcgTrace({ state, label }: { state: HealthVitalState; label: string }) {
  const path = ecgPaths[state];
  return <>
    <span className="ov-ecg-status"><i aria-hidden="true" /><strong>{label}</strong></span>
    <svg className="ov-ecg-wave" viewBox="0 0 160 36" preserveAspectRatio="none" aria-hidden="true">
      <path className="ov-ecg-base" d={path} pathLength={160} />
      <path className="ov-ecg-sweep" d={path} pathLength={160} />
    </svg>
  </>;
}

function healthChecks(health: OverviewData['health']) {
  const { broken_refs: broken, format_mismatches: formats, duplicate_groups: duplicates } = health;
  return [
    { title: t.overview.brokenLinks, count: broken, unit: t.overview.brokenUnit(broken), to: href('hygiene', { section: 'broken' }) },
    { title: t.overview.formatIssues, count: formats, unit: t.overview.formatUnit(formats), to: href('hygiene', { section: 'formats' }) },
    { title: t.overview.duplicateFiles, count: duplicates, unit: t.overview.duplicateUnit(duplicates ?? 0), to: href('hygiene', { section: 'duplicates' }) },
  ];
}

function HealthJump({ health }: { health: OverviewData['health'] }) {
  const vital = evaluateHealthVital(health);
  const issues = healthChecks(health).filter(check => check.count);
  const total = issues.reduce((sum, issue) => sum + (issue.count ?? 0), 0);
  const metric = health.hygiene_state === 'error' ? t.overview.healthIncomplete
    : vital.state === 'scanning' ? t.overview.analyzing
      : total ? t.overview.issueCount(total) : t.overview.noIssues;
  return <section className="ov-jump-card ov-health" data-kind="hygiene" data-vital={vital.state} aria-label={t.overview.healthCleanup}>
    <a className="ov-health-main" href={href('hygiene')} title={t.overview.healthTitle(vital.label, vital.summary)}>
      <span className="ov-jump-head">
        <span className="ov-jump-icon"><Activity size={16} aria-hidden="true" /></span>
        <span className="ov-jump-label">{t.hygiene.text.healthRadar}</span>
        <ArrowRight size={14} className="ov-jump-arrow" aria-hidden="true" />
      </span>
      <span className="ov-ecg" data-vital={vital.state}><EcgTrace {...vital} /></span>
    </a>
    <div className="ov-health-summary">
      <strong className="ov-jump-metric">{metric}</strong>
      <ArrowLink to={href('cleanup')}>{t.overview.cleanup}</ArrowLink>
    </div>
    {issues.length > 0 && <div className="ov-health-issues">
      {issues.map(({ title, count, unit, to }) => <a key={to} href={to}>
        <span>{title}</span><b>{number.format(count ?? 0)}<span className="visually-hidden">{unit}</span></b>
      </a>)}
    </div>}
  </section>;
}

export function CoreJumpStrip({ data, taxonomy }: { data: OverviewData; taxonomy: Taxonomy | null }) {
  const jumps = buildCoreJumps(data, taxonomy);
  return <nav className="ov-jumps" aria-label={t.overview.coreWorkspace}>
    {jumps.map(item => {
      const Icon = jumpIcons[item.id];
      return <a key={item.id} className="ov-jump-card" href={item.to} data-kind={item.id}>
        <div className="ov-jump-head">
          <span className="ov-jump-icon"><Icon size={16} aria-hidden="true" /></span>
          <span className="ov-jump-label">{item.label}</span>
          <ArrowRight size={14} className="ov-jump-arrow" aria-hidden="true" />
        </div>
        <strong className="ov-jump-metric" data-empty={item.empty ? '' : undefined}>{item.metric}</strong>
        <span className="ov-jump-detail">{item.detail}</span>
        <DestinationArt kind={item.id} data={data} taxonomy={taxonomy} />
      </a>;
    })}
    <HealthJump health={data.health} />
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
  review: ReviewState;
}

export function JudgingModule({
  meta, taxonomy, batch, batchError, canUndo, undone, retry, undoBatch, review,
}: JudgingModuleProps) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const { start, starting, error: startError } = useJudgeStart(retry);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [undoneStage, setUndoneStage] = useState<{ id: string; stage: 'placed' | 'folders' } | null>(null);
  const active = !!batch && ['organizing', 'running', 'cancelling', 'applying', 'paused'].includes(batch.state);
  const indeterminate = !!batch && ['organizing', 'applying', 'cancelling'].includes(batch.state);
  const hasPlacements = !!batch && (batch.placed > 0 || batch.disputed > 0);
  const batchUndone = !!batch && undone === batch.id;
  const undoStage: 'placed' | 'folders' = batchUndone || !hasPlacements ? 'folders' : 'placed';
  const undoLabel = undoStage === 'placed' ? t.overview.undoPlacement : t.overview.deleteCreatedFolders;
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

  const batchHeading = !batch ? ''
    : active || batch.state === 'error' ? batchLabels[batch.state]
      : batchUndone
        ? (canUndo ? t.overview.placementsUndone
          : !batchError && undoneStage?.id === batch.id && undoneStage.stage === 'folders' ? t.overview.createdFoldersDeleted : t.overview.placementsUndone)
        : batch.state === 'cancelled' && !hasPlacements
          ? (canUndo ? t.overview.foldersCreatedCancelled : t.overview.classificationCancelled)
          : t.overview.placedFiles(batch.placed, batch.state === 'cancelled');

  const batchStatus = batch && <div className="ov-judge-batch">
    <div className="ov-judge-batch-head">
      <strong role="status">{batchHeading}</strong>
      <div className="ov-judge-batch-actions">
        {active && <Button className="quiet" disabled={busy || !['organizing', 'running', 'paused'].includes(batch.state)} onClick={() => void update('cancel')}>{t.common.cancel}</Button>}
        {batch.state === 'paused' && <Button disabled={busy} onClick={() => void update('resume')}>{t.overview.resume}</Button>}
        {!active && canUndo && <Button className="quiet" disabled={!undo.active} onClick={() => void runUndo(batch)}>{undoLabel}</Button>}
      </div>
    </div>
    {active && (indeterminate
      ? <progress className="ov-judge-progress" aria-label={t.overview.classificationProgress} />
      : <progress className="ov-judge-progress" aria-label={t.overview.classificationProgress} value={batch.done} max={batch.total || 1} />)}
    <small className="ov-judge-meta">
      {batch.state === 'organizing'
        ? t.overview.totalFiles(batch.total)
        : t.overview.batchProgress(batch.done, batch.total, batch.agreed, batch.disputed)}
    </small>
    {batch.error && <p className="judge-warning">{batch.error}</p>}
  </div>;

  const actionable = batchKinds.reduce((sum, kind) => sum + (taxonomy?.counts[kind].unjudged ?? 0), 0);
  const manual = disputed > 0 || !!review.counts?.total;
  const showSummary = !active && (unjudged > 0 || (!manual && review.counts && !batch));
  const showArt = !manual && !active && unjudged > 0;

  return <section className="ov-mod" aria-labelledby="ov-judge-title" data-manual={manual || undefined}>
    <header className="ov-mod-head">
      <h2 id="ov-judge-title"><Scale size={16} aria-hidden="true" />{t.overview.organizeReview}</h2>
    </header>
    <ReviewRows {...review} disputed={disputed} />
    {showArt && <SortingArt assets={assetUnjudged} docs={docUnjudged} />}
    {showSummary && <div className="ov-judge-summary">
      {unjudged > 0 ? <div className="ov-judge-figure">
        {t.overview.unclassifiedFigure(unjudged, <strong key="total">{number.format(unjudged)}</strong>, text => <span key="detail">{text}</span>, breakdown)}
      </div> : <p className="ov-mod-calm"><CheckCircle2 size={14} aria-hidden="true" />{t.overview.noUnclassified}</p>}
    </div>}
    {!active && actionable > 0 && <div className="ov-judge-controls">
      <Button className="ov-judge-cta" disabled={starting} aria-busy={starting}
        onClick={() => { setMessage(''); void start({ work: 'classify', kinds: batchKinds }); }}>
        <Sparkles size={14} aria-hidden="true" />{actionable === unjudged ? t.overview.sendToAI : t.overview.classifyCount(actionable)}
      </Button>
    </div>}
    {batchStatus}
    {batchError && <div className="ov-inline-error"><p className="judge-warning">{batchError}</p><Button className="quiet" onClick={retry}>{t.common.retry}</Button></div>}
    {(message || startError) && <p className="judge-warning" role="status">{message || startError}</p>}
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
        <ArrowLink to={href('units', { type: primary.id })}>{t.overview.allNamed(primary.label)}</ArrowLink>
      </div>
    </header>
    <UnitDistribution amounts={summaryGroups.map(group => group.units.length)} />
    {summaryGroups.length > 0 && <div className="ov-unit-pills">
      {summaryGroups.map(group => <a key={group.id} className="ov-unit-pill" href={href('units', { type: primary.id, group: group.id })}>
        <span>{group.label}</span><b>{number.format(group.units.length)}</b>
      </a>)}
    </div>}
    {topUnits.length > 0 ? <ul className="ov-unit-list">
      {topUnits.map(unit => <li key={unit.id}>
        <a href={href('units', { type: primary.id, id: unit.id })} title={unit.title}>
          <span className="ov-unit-name">{unit.title}</span>
          <small>{t.overview.fileCount(unit.files)}</small>
        </a>
      </li>)}
    </ul> : <p className="ov-mod-calm">{t.overview.noActiveNamed(primary.label)}</p>}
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
        {recent.length > 0 && <button type="button" className="bd2-quiet ov-topic-new" onClick={startNewTopic}>
          <Plus size={14} aria-hidden="true" />{t.overview.newConversation}
        </button>}
      </div>
    </header>
    {recent.length > 0 ? <ul className="ov-topic-list" aria-label={t.overview.recentConversations}>
      {recent.map(topic => <li key={topic.id}>
        <button type="button" className="ov-topic-row" onClick={() => resumeTopic(topic.id)} title={topic.title}>
          <MessageSquare size={14} aria-hidden="true" />
          <span className="ov-topic-title">{topic.title || t.overview.untitledConversation}</span>
          <time className="ov-topic-time">{formatTopicTime(topic.updated)}</time>
        </button>
      </li>)}
    </ul> : <div className="ov-assistant-empty">
      <CardIllustration kind="assistant" />
      <p className="ov-mod-calm">{failed ? t.overview.conversationsFailed : fetched === null ? t.overview.loadingConversations : t.overview.noConversations}</p>
      <button type="button" className="button quiet assistant-action ov-topic-start" onClick={startNewTopic} inert={fetched === null} data-pending={fetched === null || undefined}>{t.overview.startConversation}<ArrowRight size={14} aria-hidden="true" /></button>
    </div>}
  </section>;
}

export function OverviewPanelModule({ meta }: { meta: Meta }) {
  const panels = overviewPanels(meta);
  if (!panels.length) return null;
  return <section className="ov-mod ov-mod-panels" aria-labelledby="ov-panels-title">
    <header className="ov-mod-head">
      <h2 id="ov-panels-title"><Puzzle size={16} aria-hidden="true" />{panels.length === 1 ? panels[0].title : t.overview.pluginComponents}</h2>
    </header>
    <PluginPanels path="" mount="overview" />
  </section>;
}

const inboxQueues = [
  { key: 'assets', title: t.overview.assetSuggestions, icon: Images },
  { key: 'docs', title: t.overview.docSuggestions, icon: FileText },
  { key: 'review', title: t.overview.assetsToReview, icon: List },
] as const;

interface ReviewState { counts: PendingCounts | null; failed: boolean }

function ReviewRows({ counts, failed, disputed = 0 }: ReviewState & { disputed?: number }) {
  const queues = inboxQueues.filter(({ key }) => counts?.[key]);
  return <>
    {!counts && <p className="ov-mod-calm">{failed ? t.overview.countsFailed : t.overview.loadingCounts}</p>}
    {(disputed > 0 || queues.length > 0) && <ul className="ov-row-list">
      {disputed > 0 && <li><a href={href('inbox', { queue: 'disputes' })}>
        <Scale size={14} aria-hidden="true" /><strong>{t.overview.needsDecisionCount(disputed)}</strong><ArrowRight size={14} aria-hidden="true" />
      </a></li>}
      {counts && queues.map(({ key, title, icon: Icon }) => <li key={key}>
        <a href={href('inbox', { queue: key })} data-pending="true">
          <Icon size={14} aria-hidden="true" /><strong>{title}</strong>
          <small>{t.overview.queueCount(key, counts[key])}</small><ArrowRight size={14} aria-hidden="true" />
        </a>
      </li>)}
    </ul>}
  </>;
}

export function InboxModule({ counts, failed }: ReviewState) {
  if (counts?.total === 0) return null;
  return <section className="ov-mod ov-mod-inbox" aria-labelledby="ov-inbox-title">
    <header className="ov-mod-head">
      <h2 id="ov-inbox-title"><Inbox size={16} aria-hidden="true" />{t.overview.needsDecision}</h2>
    </header>
    <ReviewRows counts={counts} failed={failed} />
  </section>;
}

export function ExtensionsStrip({ items }: { items: readonly ExtensionSurfaceInfo[] }) {
  if (!items.length) return null;
  const visible = items.filter(item => item.showsOnOverview);
  const headless = items.filter(item => !item.showsOnOverview);
  return <div className="ov-ext-strip" aria-label={t.overview.enabledExtensions}>
    {visible.length > 0 && <>
      <span className="ov-ext-label"><Puzzle size={14} aria-hidden="true" />{t.overview.overviewMounts}</span>
      <ul className="ov-ext-pills">
        {visible.map(item => <li key={item.id} data-kind={item.source}>
          {item.source === 'pack' ? <Layers size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
          <span>{item.label}</span>
        </li>)}
      </ul>
    </>}
    {headless.length > 0 && <span className="ov-ext-headless" title={locale === 'zh-TW' ? headless.map(item => item.label).join('、') : conjunction.format(headless.map(item => item.label))}>
      {t.overview.backgroundRules(headless.length)}
    </span>}
    <a className="ov-ext-manage" href={href('settings')}>{t.overview.manageExtensions}<ArrowRight size={14} aria-hidden="true" /></a>
  </div>;
}
