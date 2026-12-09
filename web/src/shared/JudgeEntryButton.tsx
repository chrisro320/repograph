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
  !!batch && ['organizing', 'running', 'applying', 'cancelling', 'paused'].includes(batch.state);

export function JudgeEntryButton({ meta, scope, taxonomy }: { meta: Meta; scope: ClassifyScope; taxonomy: Taxonomy | null }) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const [work, setWork] = useState<JudgePlanInput | null>(null);
  const batchRead = useRead('judgeBatch', canClassify ? [] : null);
  const batch = batchRead.resource.state === 'ready' ? batchRead.resource.data : null;
  const active = activeBatch(batch);
  useBackgroundRead(canClassify && active && batch?.state !== 'paused', batchRead.retry);

  if (!canClassify) return null;

  const hasCategories = !!taxonomy && taxonomy[scope].length > 0;
  const unjudged = taxonomy?.counts[scope].unjudged ?? 0;
  const disputed = taxonomy?.counts[scope].disputed ?? 0;

  if (active && batch) {
    const label = batch.state === 'paused' ? '判讀已暫停'
      : batch.state === 'organizing' ? '正在建立資料夾' : `判讀中 ${number.format(batch.done)}／${number.format(batch.total)}`;
    return <a className="button judge-entry-btn is-active" href={href('overview')} title="前往專案總覽查看判讀進度">
      {batch.state === 'paused' ? <Sparkles size={14} aria-hidden="true" /> : <LoaderCircle size={14} className="spinning" aria-hidden="true" />}
      <span>{label}</span>
    </a>;
  }

  const canRun = unjudged > 0 && (hasCategories || meta.judging.draft_taxonomy);
  if (!canRun && !disputed) return null;

  return <>
    {canRun && <button type="button" className="button judge-entry-btn"
      title={`把 ${number.format(unjudged)} 個未分類${judgeKinds[scope]}送去判讀`}
      onClick={() => setWork({ work: 'classify', kinds: [scope] })}>
      <Sparkles size={14} aria-hidden="true" />
      <span>送去判讀</span>
      <b className="judge-entry-count">{number.format(unjudged)}</b>
    </button>}
    {!canRun && disputed > 0 && <a className="button judge-entry-btn" href={href('inbox', { queue: 'disputes' })}>
      <span>待決定</span>
      <b className="judge-entry-count">{number.format(disputed)}</b>
    </a>}
    {work && <JudgePlanDialog input={work} close={() => setWork(null)} done={() => { setWork(null); batchRead.retry(); }} />}
  </>;
}
