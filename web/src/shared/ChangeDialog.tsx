import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AppliedChange, ChangePlan, FileActionPlugin, ImporterPlugin, PlannedFile } from '@contract';
import { api } from '../api';
import { errorMessage } from '../api/hooks';
import type { Resource } from '../api/hooks';
import { Button, Dialog, Empty, Skeleton } from '../design/ui';
import { bytes, number } from './format';
import { indexPatch, patchPage } from './patch';
import { PatchTable } from './PatchTable';
import { Failure } from './ui';
import { pathPicker } from './pathPicker';
import './patch.css';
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

function PlanFiles({ plan, importing }: { plan: ChangePlan; importing: boolean }) {
  if (!plan.files.length) return <Empty title="沒有需要修改的地方">{plan.summary}</Empty>;
  const label = (op: PlannedFile['op']) => op === 'create' ? '新增' : op === 'delete_to_trash' ? '移到回收區' : importing ? '取代' : '修改';
  return <ul className="change-files">{plan.files.map(file => <li key={file.path}>
    <div className="change-file"><span className="change-op" data-op={file.op}>{label(file.op)}</span><code>{file.path}</code><small>{sizes(file)}</small></div>
    {file.derived_from && <small className="change-origin">來自 {file.derived_from}</small>}
    {file.diff && <FilePatch diff={file.diff} path={file.path} />}
    {file.truncated && <p className="change-note">修改太多，只列出開頭的部分。</p>}
  </li>)}</ul>;
}

export function ChangeDialog({ target, onClose, onApplied }: {
  target: ChangeTarget; onClose: () => void; onApplied: (change: AppliedChange) => void;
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
  const ready = plan?.state === 'ready' ? plan.data : null;
  const planId = ready?.plan_id ?? null;
  async function apply(id: string) {
    setApplying(true);
    setError('');
    session.plan = null;
    try {
      onApplied(await api.applyPlan(id));
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
      setPlan(null);
    } finally {
      setApplying(false);
    }
  }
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
  return <Dialog open title={title} onClose={() => { if (!applying) onClose(); }}>
    <form className="change-dialog" onSubmit={event => {
      event.preventDefault();
      if (planId) void apply(planId);
      else if (!importing || source.trim()) load(planFor(target, source.trim()));
    }}>
      <p className="change-lead">{lead}</p>
      {target.kind === 'import' && (pathPicker ? <div className="change-source">
        <span>外部資料夾</span>
        <div className="change-source-pick"><Button disabled={applying} onClick={() => void pickSource()}>選擇資料夾…</Button><code>{source || '尚未選擇資料夾'}</code></div>
      </div> : <label className="change-source">
        <span>外部資料夾的完整路徑</span>
        <input value={source} disabled={applying} placeholder="例如 /home/you/reports" autoComplete="off" spellCheck={false} required onChange={event => changeSource(event.target.value)} />
      </label>)}
      <div className="change-body">
        {plan === null ? <p className="change-placeholder">{importing ? `${pathPicker ? '選好' : '填好'}來源資料夾後，按「產生預覽」看看會匯入哪些檔案。` : ''}</p>
          : plan.state === 'loading' ? <Skeleton variant="rows" count={4} label="正在產生預覽…" />
          : plan.state === 'error' ? <Failure error={plan.error} retry={() => load(planFor(target, source.trim()))} />
          : <>{plan.data.files.length > 0 && <p className="change-summary">{plan.data.summary}</p>}<PlanFiles plan={plan.data} importing={importing} /></>}
      </div>
      {error && <p className="change-error" role="alert">{error}</p>}
      <div className="change-actions">
        <Button className="quiet" disabled={applying} onClick={onClose}>{ready && !planId ? '關閉' : '取消'}</Button>
        {planId ? <Button type="submit" className="primary" disabled={applying}>{applying ? '正在套用…' : `套用（${number.format(ready?.files.length ?? 0)} 個檔案）`}</Button>
          : (importing || plan === null) && <Button type="submit" className="primary" disabled={importing && !source.trim() || plan?.state === 'loading'}>{importing ? '產生預覽' : '重新產生'}</Button>}
      </div>
    </form>
  </Dialog>;
}
