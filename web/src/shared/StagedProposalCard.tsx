import { useMemo, useState } from 'react';
import type { AppliedChange, ChangePlan, Meta, PlannedFile } from '@contract';
import { api } from '../api';
import { errorMessage, useMeta } from '../api/hooks';
import { Button, Empty } from '../design/ui';
import { AccessNote } from './AccessNote';
import { bytes, number } from './format';
import { indexPatch, patchPage } from './patch';
import { PatchTable } from './PatchTable';
import './patch.css';
import './stagedProposal.css';

type Phase = 'ready' | 'applying' | 'discarding' | 'applied' | 'undoing' | 'undone' | 'closed';

function sizes(file: PlannedFile) {
  if (file.op === 'create') return file.after === null ? '' : bytes(file.after);
  if (file.op === 'delete_to_trash') return file.before === null ? '' : bytes(file.before);
  return file.before === null || file.after === null ? '' : `${bytes(file.before)} → ${bytes(file.after)}`;
}

function FilePatch({ diff, path }: { diff: string; path: string }) {
  const rows = useMemo(() => {
    const index = indexPatch(diff);
    return index.checkpoints.flatMap((_, page) => patchPage(diff, index, page + 1));
  }, [diff]);
  return <PatchTable rows={rows} label={`${path} 的修改內容`} />;
}

function ProposalFiles({ plan, importing }: { plan: ChangePlan; importing: boolean }) {
  if (!plan.files.length) return <Empty title="沒有需要修改的地方">{plan.summary}</Empty>;
  const label = (op: PlannedFile['op']) => op === 'create' ? '新增' : op === 'delete_to_trash' ? '移到回收區' : importing ? '取代' : '修改';
  return <ul className="change-files">{plan.files.map(file => <li key={file.path}>
    <div className="change-file"><span className="change-op" data-op={file.op}>{label(file.op)}</span><code>{file.path}</code><small>{sizes(file)}</small></div>
    {file.derived_from && <small className="change-origin">來自 {file.derived_from}</small>}
    {file.diff && <FilePatch diff={file.diff} path={file.path} />}
    {file.truncated && <p className="change-note">修改太多，只列出開頭的部分。</p>}
  </li>)}</ul>;
}

export function StagedProposalCard({ plan, variant, readOnly, meta, importing = false, onApplied, onDismiss, onFailed, onApplying }: {
  plan: ChangePlan; variant: 'dialog' | 'inline'; readOnly: boolean; meta?: Meta; importing?: boolean;
  onApplied?: (change: AppliedChange) => void; onDismiss?: () => void; onFailed?: (message: string) => void; onApplying?: (busy: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>('ready');
  const { meta: currentMeta } = useMeta();
  const access = meta ?? currentMeta;
  const locked = readOnly || !!access?.read_only;
  const [applied, setApplied] = useState<AppliedChange | null>(null);
  const [error, setError] = useState('');
  const id = plan.plan_id;
  const count = number.format(plan.files.length);
  async function apply() {
    if (!id || locked || phase !== 'ready') return;
    setPhase('applying');
    setError('');
    onApplying?.(true);
    try {
      const change = await api.applyPlan(id);
      setApplied(change);
      setPhase('applied');
      onApplied?.(change);
    } catch (failure) {
      setPhase('closed');
      if (onFailed) onFailed(errorMessage(failure));
      else setError(errorMessage(failure));
    } finally {
      onApplying?.(false);
    }
  }
  async function dismiss() {
    if (phase !== 'ready') return;
    if (id) {
      setPhase('discarding');
      setError('');
      onApplying?.(true);
      try { await api.discardPlan(id); }
      catch (failure) { setError(errorMessage(failure)); setPhase('ready'); return; }
      finally { onApplying?.(false); }
    }
    setPhase('closed');
    onDismiss?.();
  }
  async function undo() {
    if (!applied || locked) return;
    setPhase('undoing');
    setError('');
    try {
      await api.undoChange(applied.batch_id);
      setPhase('undone');
    } catch (failure) {
      setError(errorMessage(failure));
      setPhase('applied');
    }
  }
  const pending = phase === 'ready' || phase === 'applying' || phase === 'discarding';
  const inFlight = phase === 'applying' || phase === 'discarding';
  const applyButton = id && pending && <Button className="primary" disabled={locked || inFlight} onClick={() => void apply()}>
    {phase === 'applying' ? '正在套用…' : `套用（${count} 個檔案）`}</Button>;
  const failure = error && <p className="change-error" role="alert">{error}</p>;
  if (variant === 'dialog') return <>
    <div className="change-body">{plan.files.length > 0 && <p className="change-summary">{plan.summary}</p>}<ProposalFiles plan={plan} importing={importing} /></div>
    {failure}
    <div className="change-actions">
      {pending && <AccessNote meta={access} className="change-note" />}
      <Button className="quiet" disabled={inFlight} onClick={() => void dismiss()}>{phase === 'discarding' ? '正在捨棄…' : id ? '取消' : '關閉'}</Button>
      {applyButton}
    </div>
  </>;
  return <section className="proposal-card" aria-label={plan.label} data-phase={phase}>
    <header className="proposal-head"><strong>{plan.label}</strong><small>{count} 個檔案</small></header>
    {plan.files.length > 0 && <p className="change-summary">{plan.summary}</p>}
    <div className="proposal-files"><ProposalFiles plan={plan} importing={importing} /></div>
    {failure}
    <div className="change-actions">
      {(pending || phase === 'applied' || phase === 'undoing') && <AccessNote meta={access} className="change-note" />}
      {pending && !id && plan.files.length > 0 && <p className="change-note">提案已失效。</p>}
      {pending && id && <Button className="quiet" disabled={inFlight} onClick={() => void dismiss()}>{phase === 'discarding' ? '正在捨棄…' : '捨棄'}</Button>}
      {applyButton}
      {(phase === 'applied' || phase === 'undoing') && applied && <>
        <span className="proposal-state" role="status">已套用 {number.format(applied.files)} 個檔案。</span>
        <Button disabled={locked || phase === 'undoing'} onClick={() => void undo()}>{phase === 'undoing' ? '正在復原…' : '復原整批'}</Button>
      </>}
      {phase === 'undone' && <span className="proposal-state" role="status">已整批復原。</span>}
      {phase === 'closed' && !error && <span className="proposal-state" role="status">已捨棄這份提案。</span>}
    </div>
  </section>;
}
