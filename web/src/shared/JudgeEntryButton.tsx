import { useState } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import type { ClassifyScope, JudgeBatch, JudgePlanInput, Meta, Taxonomy } from '@contract';
import { useRead } from '../api/hooks';
import { href } from '../routes';
import { useBackgroundRead } from './backgroundRead';
import { number } from './format';
import { judgeKinds, JudgePlanDialog } from './JudgePlanDialog';
import './judge.css';

const activeBatch = (batch: JudgeBatch | null) =>
  !!batch && (batch.state === 'running' || batch.state === 'applying' || batch.state === 'cancelling' || batch.state === 'paused');

export function JudgeEntryButton({ meta, scope, taxonomy }: { meta: Meta; scope: ClassifyScope; taxonomy: Taxonomy | null }) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const canDraft = !meta.read_only && meta.judging.draft_taxonomy;
  const [work, setWork] = useState<JudgePlanInput | null>(null);
  const batchRead = useRead('judgeBatch', canClassify ? [] : null);
  const batch = batchRead.resource.state === 'ready' ? batchRead.resource.data : null;
  const active = activeBatch(batch);
  useBackgroundRead(canClassify && active && batch?.state !== 'paused', batchRead.retry);

  if (!canClassify && !canDraft) return null;
  if (!taxonomy && !active) return null;

  const draftSlot = `repograph.judgeDraft:${meta.project_session}:${meta.repo_root}`;
  const hasCategories = !!taxonomy && taxonomy[scope].length > 0;
  const total = taxonomy?.counts[scope].total ?? 0;
  const unjudged = taxonomy?.counts[scope].unjudged ?? 0;
  const disputed = taxonomy?.counts[scope].disputed ?? 0;

  if (active && batch) {
    const label = batch.state === 'paused' ? '判讀已暫停' : `判讀中 ${number.format(batch.done)}／${number.format(batch.total)}`;
    return <a className="button judge-entry-btn is-active" href={href('overview')} title="前往專案總覽查看判讀進度">
      {batch.state === 'paused' ? <Sparkles size={14} aria-hidden="true" /> : <LoaderCircle size={14} className="spinning" aria-hidden="true" />}
      <span>{label}</span>
    </a>;
  }

  const needsDraft = !hasCategories && total > 0 && canDraft;
  const canRunClassify = hasCategories && canClassify;
  if (!needsDraft && !canRunClassify) return null;

  const openDraft = (id: string) => {
    sessionStorage.setItem(draftSlot, id);
    window.location.hash = href('overview', { draft: id });
  };

  if (needsDraft) {
    return <>
      <button type="button" className="button judge-entry-btn" onClick={() => setWork({ work: 'draft', kinds: [scope] })}>
        <Sparkles size={14} aria-hidden="true" />
        <span>產生{judgeKinds[scope]}分類草稿</span>
      </button>
      {work && <JudgePlanDialog input={work} close={() => setWork(null)} done={id => { setWork(null); if (id) openDraft(id); }} />}
    </>;
  }

  return <>
    <button type="button" className="button judge-entry-btn" disabled={!unjudged}
      title={unjudged ? `把 ${number.format(unjudged)} 個未分類${judgeKinds[scope]}送去判讀` : `目前沒有未分類的${judgeKinds[scope]}`}
      onClick={() => setWork({ work: 'classify', kinds: [scope] })}>
      <Sparkles size={14} aria-hidden="true" />
      <span>送去判讀</span>
      {unjudged > 0 && <b className="judge-entry-count">{number.format(unjudged)}</b>}
    </button>
    {!unjudged && disputed > 0 && <a className="button judge-entry-btn" href={href('inbox', { queue: 'disputes' })}>
      <span>待決定</span>
      <b className="judge-entry-count">{number.format(disputed)}</b>
    </a>}
    {work && <JudgePlanDialog input={work} close={() => setWork(null)} done={() => { setWork(null); batchRead.retry(); }} />}
  </>;
}
