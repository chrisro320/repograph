import { t } from '../i18n';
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
  const title = target.kind === 'action' ? target.action.label : t.shared.changeDialog.importDestination(target.dest);
  const ready = plan?.state === 'ready' ? plan.data : null;
  return <Dialog open title={title} onClose={() => { if (!applying) onClose(); }}>
    <form className="change-dialog" onSubmit={event => {
      event.preventDefault();
      if (!ready && (!importing || source.trim())) load(planFor(target, source.trim()));
    }}>
      {importing && <p className="change-lead">{t.shared.changeDialog.importNotice}</p>}
      {target.kind === 'import' && (pathPicker ? <div className="change-source">
        <span>{t.shared.changeDialog.externalFolder}</span>
        <div className="change-source-pick"><Button disabled={applying} onClick={() => void pickSource()}>{t.shared.changeDialog.chooseFolder}</Button><code>{source || t.shared.changeDialog.noFolderSelected}</code></div>
      </div> : <label className="change-source">
        <span>{t.shared.changeDialog.externalFolderPath}</span>
        <input value={source} disabled={applying} placeholder={t.shared.changeDialog.pathExample} autoComplete="off" spellCheck={false} required onChange={event => changeSource(event.target.value)} />
      </label>)}
      {ready ? <StagedProposalCard plan={ready} variant="dialog" readOnly={readOnly} importing={importing}
        onDismiss={onClose} onApplying={setApplying}
        onApplied={change => { session.plan = null; onApplied(change); onClose(); }}
        onFailed={message => { session.plan = null; setError(message); setPlan(null); }} /> : <>
        <div className="change-body">
          {plan?.state === 'loading' ? <Skeleton variant="rows" count={4} label={t.shared.changeDialog.generatingPreview} />
            : plan?.state === 'error' && <Failure error={plan.error} retry={() => load(planFor(target, source.trim()))} />}
        </div>
        {error && <p className="change-error" role="alert">{error}</p>}
        <div className="change-actions">
          <Button className="quiet" onClick={onClose}>{t.common.cancel}</Button>
          <Button type="submit" className="primary" disabled={importing && !source.trim() || plan?.state === 'loading'}>{importing ? t.shared.changeDialog.generatePreview : t.shared.changeDialog.regenerate}</Button>
        </div>
      </>}
    </form>
  </Dialog>;
}
