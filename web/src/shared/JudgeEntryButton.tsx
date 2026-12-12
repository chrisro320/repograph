import { t } from '../i18n';
import { LoaderCircle } from 'lucide-react';
import type { ClassifyScope, JudgeBatch, Meta, Taxonomy } from '@contract';
import { useRead } from '../api/hooks';
import { href } from '../routes';
import { useBackgroundRead } from './backgroundRead';
import { ClassificationIcon } from './ClassificationIcon';
import { number } from './format';
import { useJudgeStart } from './judgeStart';
import './judge.css';

const activeBatch = (batch: JudgeBatch | null) =>
  !!batch && ['organizing', 'running', 'applying', 'cancelling', 'paused'].includes(batch.state);

export function JudgeEntryButton({ meta, scope, taxonomy }: { meta: Meta; scope: ClassifyScope; taxonomy: Taxonomy | null }) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const batchRead = useRead('judgeBatch', canClassify ? [] : null);
  const { start, starting, error } = useJudgeStart(batchRead.retry);
  const batch = batchRead.resource.state === 'ready' ? batchRead.resource.data : null;
  const active = activeBatch(batch);
  useBackgroundRead(canClassify && active && batch?.state !== 'paused', batchRead.retry);

  if (!canClassify) return null;

  const hasCategories = !!taxonomy && taxonomy[scope].length > 0;
  const unjudged = taxonomy?.counts[scope].unjudged ?? 0;
  const disputed = taxonomy?.counts[scope].disputed ?? 0;

  if (active && batch) {
    const label = batch.state === 'paused' ? t.shared.judgeEntryButton.classificationPaused
      : batch.state === 'organizing' ? t.shared.judgeEntryButton.creatingFolder : t.shared.judgeEntryButton.classificationProgress(batch.done, batch.total);
    return <a className="button judge-entry-btn is-active" href={href('overview')} title={t.shared.judgeEntryButton.viewClassificationProgress}>
      {batch.state === 'paused' ? <ClassificationIcon /> : <LoaderCircle size={14} className="spinning" aria-hidden="true" />}
      <span>{label}</span>
    </a>;
  }

  const canRun = unjudged > 0 && (hasCategories || meta.judging.draft_taxonomy);
  if (!canRun && !disputed) return null;

  return <>
    {canRun && <button type="button" className="button judge-entry-btn" disabled={starting} aria-busy={starting}
      title={t.shared.judgeEntryButton.classifyUnsorted(unjudged, scope)}
      onClick={() => void start({ work: 'classify', kinds: [scope] })}>
      <ClassificationIcon />
      <span>{t.shared.judgeEntryButton.classifyWithAI}</span>
      <b className="judge-entry-count">{number.format(unjudged)}</b>
    </button>}
    {error && <span className="judge-warning" role="status">{error}</span>}
    {disputed > 0 && <a className="button judge-entry-btn" href={href('inbox', { queue: 'disputes' })}>
      <span>{t.shared.judgeEntryButton.needsDecision}</span>
      <b className="judge-entry-count">{number.format(disputed)}</b>
    </a>}
  </>;
}
