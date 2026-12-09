import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { ClassifyScope, JudgeBatch, JudgePlanInput, Meta, Taxonomy } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { number } from '../../shared/format';
import { usePageUndo } from '../../shared/pageUndo';
import { judgeKinds, judgeMoney, JudgePlanDialog } from './JudgePlanDialog';
import '../../shared/judge.css';

const scopes: ClassifyScope[] = ['assets', 'docs'];
const labels: Record<JudgeBatch['state'], string> = {
  running: '正在判讀', paused: '判讀已暫停', applying: '正在放入分類', cancelling: '正在停止判讀',
  done: '判讀完成', cancelled: '判讀已取消', error: '判讀未完成',
};

export function JudgeReminders({ meta, taxonomy, openDraft, resumeDraft }: { meta: Meta; taxonomy: Taxonomy | null; openDraft: (id: string) => void; resumeDraft: string | null }) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const canDraft = !meta.read_only && meta.judging.draft_taxonomy;
  const read = useRead('judgeBatch', canClassify ? [] : null);
  const held = useHeld(read.resource);
  const lastBatch = useRef<JudgeBatch | null>(null);
  const batch = held.state === 'ready' ? held.data : lastBatch.current;
  useEffect(() => { if (held.state === 'ready') lastBatch.current = held.data; }, [held]);
  const [work, setWork] = useState<JudgePlanInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [undoOutcome, setUndoOutcome] = useState<{ id: string; result: 'undone' | 'expired' } | null>(null);
  const running = !!batch && (batch.state === 'running' || batch.state === 'cancelling' || batch.state === 'applying');
  useBackgroundRead(canClassify && running, read.retry);
  const active = !!batch && (running || batch.state === 'paused');
  const canUndo = canClassify && read.resource.state === 'ready' && !read.fetching && !!batch?.undoable && batch.id !== undoOutcome?.id && !busy;
  const undo = usePageUndo(canUndo ? batch : null, canUndo, () => void update('undo'), canUndo ? '復原這批判讀' : null);
  const unjudged = (taxonomy?.counts.assets.unjudged ?? 0) + (taxonomy?.counts.docs.unjudged ?? 0);
  const disputed = (taxonomy?.counts.assets.disputed ?? 0) + (taxonomy?.counts.docs.disputed ?? 0);
  const draftKinds = canDraft && taxonomy ? scopes.filter(kind => !taxonomy[kind].length && taxonomy.counts[kind].total > 0) : [];
  const batchKinds = taxonomy ? scopes.filter(kind => taxonomy[kind].length > 0 && taxonomy.counts[kind].unjudged > 0) : [];

  async function update(action: 'cancel' | 'resume' | 'undo') {
    if (!batch || busy) return;
    setMessage(''); setBusy(true);
    try {
      if (action === 'undo') {
        if (!canUndo) return;
        const { revision } = await api.planned();
        const current = await api.judgeBatch();
        if (current?.id !== batch.id || !current.undoable) {
          setUndoOutcome({ id: batch.id, result: 'expired' });
          setMessage('這個復原已過期，其他變更已在之後寫入。');
          return;
        }
        await api.undo(revision);
        setUndoOutcome({ id: batch.id, result: 'undone' }); setMessage('已復原這批判讀。');
      } else await (action === 'resume' ? api.resumeJudgeBatch(batch.id) : api.cancelJudgeBatch(batch.id));
    } catch (failure) {
      if (action === 'undo' && failure instanceof RequestError && failure.status === 409) setUndoOutcome({ id: batch.id, result: 'expired' });
      setMessage(errorMessage(failure)); read.retry();
    }
    finally { setBusy(false); }
  }

  if (!canClassify && !canDraft) return null;
  if (!resumeDraft && !draftKinds.length && !(canClassify && (unjudged || disputed || batch || read.resource.state === 'error'))) return null;
  return <section className="judge-reminders" aria-labelledby="judge-reminders-title">
    <div className="bd2-section-head"><h2 id="judge-reminders-title"><Sparkles size={16} aria-hidden="true" /> 檔案分類</h2></div>
    <ul>
      {resumeDraft && <li><div><strong>有一份分類草稿</strong><small>檢查或繼續編輯上次產生的草稿。</small></div>
        <Button onClick={() => openDraft(resumeDraft)}>開啟分類草稿</Button></li>}
      {draftKinds.map(kind => <li key={kind}><div><strong>尚未建立{judgeKinds[kind]}分類</strong><small>{resumeDraft ? '產生新的草稿會取代上一份。' : '先從現有檔案取樣，草稿可在採用前調整。'}</small></div>
        <Button disabled={active} onClick={() => { setMessage(''); setWork({ work: 'draft', kinds: [kind] }); }}>產生{judgeKinds[kind]}分類草稿</Button></li>)}
      {canClassify && unjudged > 0 && <li><div><strong>有 {number.format(unjudged)} 個新檔案未分類</strong>
        <small>{!batchKinds.length ? '先建立分類，才能送去判讀。' : batchKinds.length === 1 ? `這次只送已有分類的${judgeKinds[batchKinds[0]]}。` : '確認模型與費用後才會送出。'}</small></div>
        <Button disabled={active || !batchKinds.length} onClick={() => { setMessage(''); setWork({ work: 'classify', kinds: batchKinds }); }}>送去判讀</Button></li>}
      {canClassify && disputed > 0 && <li><div><strong>{number.format(disputed)} 個需要你決定</strong><small>比較判讀理由，選擇適合的類別。</small></div>
        <a className="button" href={href('inbox', { queue: 'disputes' })}>查看需要你決定 <ArrowRight size={16} aria-hidden="true" /></a></li>}
      {canClassify && batch && <li className="judge-batch-row"><div className="judge-batch-copy">
        <strong role="status">{active || batch.state === 'error' ? labels[batch.state] : undoOutcome?.id === batch.id && undoOutcome.result === 'undone' ? '已復原這批判讀' :
          `已放入 ${number.format(batch.placed)} 個檔案${batch.state === 'cancelled' ? '（判讀已取消）' : ''}`}</strong>
        <div className="judge-progress-slot">{active && <progress aria-label="判讀進度" value={batch.done} max={batch.total || 1} />}</div>
        <small>{number.format(batch.done)}／{number.format(batch.total)} · 一致 {number.format(batch.agreed)} · 需要你決定 {number.format(batch.disputed)} · 失敗 {number.format(batch.failed)}
          {batch.skipped > 0 && ` · 略過 ${number.format(batch.skipped)}`}</small>
        <small>已花 {judgeMoney(batch.cost_usd)}／{batch.max_usd === null ? '未允許付費' : `上限 ${judgeMoney(batch.max_usd)}`}</small>
        {batch.error && <p className="judge-warning">{batch.error}</p>}
      </div><div className="judge-actions">
        {active && <Button disabled={busy || (batch.state !== 'running' && batch.state !== 'paused')} onClick={() => void update('cancel')}>取消判讀</Button>}
        {batch.state === 'paused' && <Button className="primary" disabled={busy} onClick={() => void update('resume')}>繼續判讀</Button>}
        {!active && canUndo && <Button disabled={!undo.active} onClick={() => void update('undo')}>復原</Button>}
      </div></li>}
      {canClassify && read.resource.state === 'error' && <li><p className="judge-warning">無法取得判讀進度：{errorMessage(read.resource.error)}</p><Button onClick={read.retry}>重試</Button></li>}
    </ul>
    <div className="judge-feedback" aria-live="polite">{message}</div>
    {work && (work.work === 'draft' ? canDraft : canClassify) && <JudgePlanDialog input={work} close={() => setWork(null)} done={id => {
      setWork(null);
      if (id) openDraft(id);
    }} />}
  </section>;
}
