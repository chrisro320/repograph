import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { ClassifyScope, JudgeBatch, JudgePlanInput, Meta, Taxonomy } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { usePageUndo } from '../../shared/pageUndo';
import { judgeKinds, judgeMoney, JudgePlanDialog } from './JudgePlanDialog';
import '../../shared/judge.css';

const scopes: ClassifyScope[] = ['assets', 'docs'];
const labels: Record<JudgeBatch['state'], string> = {
  running: '正在判讀', paused: '判讀已暫停', applying: '正在放入分類', cancelling: '正在停止判讀',
  done: '判讀完成', cancelled: '判讀已取消', error: '判讀未完成',
};

function ReminderRow({ show, children }: { show: boolean; children: ReactNode }) {
  const last = useRef(children);
  useLayoutEffect(() => { if (show) last.current = children; }, [show, children]);
  return <li className="judge-reminder-row" data-shown={show || undefined} inert={!show} aria-hidden={!show || undefined}>
    <div className="judge-reminder-content">{show ? children : last.current}</div>
  </li>;
}

export function JudgeReminders({ meta, taxonomy, batch, batchError, canUndo, undone, retry, undoBatch, openDraft, resumeDraft }: {
  meta: Meta; taxonomy: Taxonomy | null; batch: JudgeBatch | null; batchError: string; canUndo: boolean; undone: string | null;
  retry: () => void; undoBatch: (batch: JudgeBatch) => Promise<void>; openDraft: (id: string) => void; resumeDraft: string | null;
}) {
  const canClassify = !meta.read_only && meta.judging.classify;
  const canDraft = !meta.read_only && meta.judging.draft_taxonomy;
  const [work, setWork] = useState<JudgePlanInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = !!batch && (batch.state === 'running' || batch.state === 'cancelling' || batch.state === 'applying' || batch.state === 'paused');
  const undo = usePageUndo(canUndo ? batch : null, canUndo, () => { if (batch) void undoBatch(batch); }, canUndo ? '復原這批判讀' : null);
  const unjudged = (taxonomy?.counts.assets.unjudged ?? 0) + (taxonomy?.counts.docs.unjudged ?? 0);
  const disputed = (taxonomy?.counts.assets.disputed ?? 0) + (taxonomy?.counts.docs.disputed ?? 0);
  const draftKinds = canDraft && taxonomy ? scopes.filter(kind => !taxonomy[kind].length && taxonomy.counts[kind].total > 0) : [];
  const batchKinds = taxonomy ? scopes.filter(kind => taxonomy[kind].length > 0 && taxonomy.counts[kind].unjudged > 0) : [];

  async function update(action: 'cancel' | 'resume') {
    if (!batch || busy) return;
    setMessage(''); setBusy(true);
    try {
      await (action === 'resume' ? api.resumeJudgeBatch(batch.id) : api.cancelJudgeBatch(batch.id));
    } catch (failure) {
      setMessage(errorMessage(failure)); retry();
    }
    finally { setBusy(false); }
  }

  if (!canClassify && !canDraft) return null;
  if (!resumeDraft && !draftKinds.length && !(canClassify && (unjudged || disputed || batch || batchError))) return null;
  const total = number.format(batch?.total ?? 0);
  const figure = (value: number) => <span className="judge-number" style={{ minInlineSize: `${total.length}ch` }}>{number.format(value)}</span>;
  const cap = batch?.max_usd;
  const money = judgeMoney(batch?.cost_usd ?? 0);
  return <section className="judge-reminders" aria-labelledby="judge-reminders-title">
    <div className="bd2-section-head"><h2 id="judge-reminders-title"><Sparkles size={16} aria-hidden="true" /> 檔案分類</h2></div>
    <ul>
      <ReminderRow show={!!resumeDraft}><div className="judge-reminder-line"><div><strong>有一份分類草稿</strong><small>檢查或繼續編輯上次產生的草稿。</small></div>
        <Button onClick={() => { if (resumeDraft) openDraft(resumeDraft); }}>開啟分類草稿</Button></div></ReminderRow>
      {scopes.map(kind => <ReminderRow key={kind} show={draftKinds.includes(kind)}><div className="judge-reminder-line"><div><strong>尚未建立{judgeKinds[kind]}分類</strong><small>{resumeDraft ? '產生新的草稿會取代上一份。' : '先從現有檔案取樣，草稿可在採用前調整。'}</small></div>
        <Button disabled={active} onClick={() => { setMessage(''); setWork({ work: 'draft', kinds: [kind] }); }}>產生{judgeKinds[kind]}分類草稿</Button></div></ReminderRow>)}
      <ReminderRow show={canClassify && unjudged > 0}><div className="judge-reminder-line"><div><strong>有 {number.format(unjudged)} 個新檔案未分類</strong>
        <small>{!batchKinds.length ? '先建立分類，才能送去判讀。' : batchKinds.length === 1 ? `這次只送已有分類的${judgeKinds[batchKinds[0]]}。` : '確認模型與費用後才會送出。'}</small></div>
        <Button disabled={active || !batchKinds.length} onClick={() => { setMessage(''); setWork({ work: 'classify', kinds: batchKinds }); }}>送去判讀</Button></div></ReminderRow>
      <ReminderRow show={canClassify && disputed > 0}><div className="judge-reminder-line"><div><strong>{number.format(disputed)} 個需要你決定</strong><small>比較判讀理由，選擇適合的類別。</small></div>
        <a className="button" href={href('inbox', { queue: 'disputes' })}>查看需要你決定 <ArrowRight size={16} aria-hidden="true" /></a></div></ReminderRow>
      <ReminderRow show={canClassify && !!batch}>{batch && <div className="judge-reminder-line judge-batch-row"><div className="judge-batch-copy">
        <strong role="status">{active || batch.state === 'error' ? labels[batch.state] : undone === batch.id ? '已復原這批判讀' :
          `已放入 ${number.format(batch.placed)} 個檔案${batch.state === 'cancelled' ? '（判讀已取消）' : ''}`}</strong>
        <div className="judge-progress-slot"><progress aria-label={active ? '判讀進度' : undefined} aria-hidden={!active || undefined} data-idle={!active || undefined} value={batch.done} max={batch.total || 1} /></div>
        <small>{figure(batch.done)}／{total} · 一致 {figure(batch.agreed)} · 需要你決定 {figure(batch.disputed)} · 失敗 {figure(batch.failed)}
          {batch.skipped > 0 && <> · 略過 {figure(batch.skipped)}</>}</small>
        <small>已花 <span className="judge-number" style={{ minInlineSize: `${Math.max(money.length, cap == null ? 0 : judgeMoney(cap).length)}ch` }}>{money}</span>／{cap == null ? '未允許付費' : `上限 ${judgeMoney(cap)}`}</small>
        {batch.error && <p className="judge-warning">{batch.error}</p>}
      </div><div className="judge-actions">
        {active && <Button disabled={busy || (batch.state !== 'running' && batch.state !== 'paused')} onClick={() => void update('cancel')}>取消判讀</Button>}
        {batch.state === 'paused' && <Button className="primary" disabled={busy} onClick={() => void update('resume')}>繼續判讀</Button>}
        {!active && canUndo && <Button disabled={!undo.active} onClick={() => void undoBatch(batch)}>復原</Button>}
      </div></div>}</ReminderRow>
      <ReminderRow show={canClassify && !!batchError}><div className="judge-reminder-line"><p className="judge-warning">{batchError}</p><Button onClick={retry}>重試</Button></div></ReminderRow>
    </ul>
    <div className="judge-feedback" aria-live="polite">{message}</div>
    {work && (work.work === 'draft' ? canDraft : canClassify) && <JudgePlanDialog input={work} close={() => setWork(null)} done={id => {
      setWork(null);
      if (id) openDraft(id);
    }} />}
  </section>;
}
