import { useCallback, useEffect, useState } from 'react';
import type { AppliedChange, ChangePlan, FileActionPlugin, ImporterPlugin } from '@contract';
import { api } from '../api';
import { errorMessage } from '../api/hooks';
import type { Resource } from '../api/hooks';
import { Button, Dialog, Skeleton } from '../design/ui';
import { Failure } from './ui';
import { pathPicker } from './pathPicker';
import { StagedProposalCard } from './StagedProposalCard';
import './stagedProposal.css';
import './changeDialog.css';

export type ChangeTarget = { kind: 'action'; action: FileActionPlugin; paths: string[] } | { kind: 'import'; importer: ImporterPlugin; dest: string };

function discard(id: string | null) {
  if (id) void api.discardPlan(id).catch(() => undefined);
}

function planFor(target: ChangeTarget, source: string) {
  return target.kind === 'action'
    ? api.planAction({ plugin: target.action.plugin, action: target.action.id, paths: target.paths })
    : api.planImport({ plugin: target.importer.plugin, source, dest: target.dest });
}

export function ChangeDialog({ target, readOnly, onClose, onApplied }: {
  target: ChangeTarget; readOnly: boolean; onClose: () => void; onApplied: (change: AppliedChange) => void;
}) {
  const [session] = useState<{ plan: string | null; cancel: (() => void) | null }>(() => ({ plan: null, cancel: null }));
  const [source, setSource] = useState('');
  const [plan, setPlan] = useState<Resource<ChangePlan> | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const importing = target.kind === 'import';
  const load = useCallback((request: Promise<ChangePlan>) => {
    session.cancel?.();
    discard(session.plan);
    session.plan = null;
    let cancelled = false;
    session.cancel = () => { cancelled = true; };
    setError('');
    setPlan({ state: 'loading' });
    request.then(next => {
      if (cancelled) { discard(next.plan_id); return; }
      session.plan = next.plan_id;
      setPlan({ state: 'ready', data: next });
    }, (failure: unknown) => { if (!cancelled) setPlan({ state: 'error', error: failure }); });
  }, [session]);
  useEffect(() => {
    if (target.kind === 'action') load(planFor(target, ''));
  }, [target, load]);
  useEffect(() => () => {
    session.cancel?.();
    discard(session.plan);
  }, [session]);
  function changeSource(value: string) {
    setSource(value);
    if (plan) { session.cancel?.(); discard(session.plan); session.plan = null; setPlan(null); }
  }
  async function pickSource() {
    try { const picked = await pathPicker?.('folder'); if (picked) changeSource(picked); }
    catch (failure) { setError(errorMessage(failure)); }
  }
  const title = target.kind === 'action' ? target.action.label : `匯入到「${target.dest}」`;
  const lead = target.kind === 'action'
    ? '先看看外掛會怎麼改，確認後才會寫入；套用後可以從提示列或檔案頁整批復原。'
    : `檔案會複製到「${target.dest}」。內容相同的會略過，同名但內容不同的會取代，套用後可以整批復原。`;
  const ready = plan?.state === 'ready' ? plan.data : null;
  return <Dialog open title={title} onClose={() => { if (!applying) onClose(); }}>
    <form className="change-dialog" onSubmit={event => {
      event.preventDefault();
      if (!ready && (!importing || source.trim())) load(planFor(target, source.trim()));
    }}>
      <p className="change-lead">{lead}</p>
      {target.kind === 'import' && (pathPicker ? <div className="change-source">
        <span>外部資料夾</span>
        <div className="change-source-pick"><Button disabled={applying} onClick={() => void pickSource()}>選擇資料夾…</Button><code>{source || '尚未選擇資料夾'}</code></div>
      </div> : <label className="change-source">
        <span>外部資料夾的完整路徑</span>
        <input value={source} disabled={applying} placeholder="例如 /home/you/reports" autoComplete="off" spellCheck={false} required onChange={event => changeSource(event.target.value)} />
      </label>)}
      {ready ? <StagedProposalCard plan={ready} variant="dialog" readOnly={readOnly} importing={importing}
        onDismiss={onClose} onApplying={setApplying}
        onApplied={change => { session.plan = null; onApplied(change); onClose(); }}
        onFailed={message => { session.plan = null; setError(message); setPlan(null); }} /> : <>
        <div className="change-body">
          {plan === null ? <p className="change-placeholder">{importing ? `${pathPicker ? '選好' : '填好'}來源資料夾後，按「產生預覽」看看會匯入哪些檔案。` : ''}</p>
            : plan.state === 'loading' ? <Skeleton variant="rows" count={4} label="正在產生預覽…" />
            : plan.state === 'error' && <Failure error={plan.error} retry={() => load(planFor(target, source.trim()))} />}
        </div>
        {error && <p className="change-error" role="alert">{error}</p>}
        <div className="change-actions">
          <Button className="quiet" onClick={onClose}>取消</Button>
          <Button type="submit" className="primary" disabled={importing && !source.trim() || plan?.state === 'loading'}>{importing ? '產生預覽' : '重新產生'}</Button>
        </div>
      </>}
    </form>
  </Dialog>;
}
