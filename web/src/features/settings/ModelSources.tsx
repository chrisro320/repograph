import { useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { JudgeModelSource, JudgeToolConfig } from '@contract';
import { judgeTools } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Tag } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';

type Removed = { id: string; label: string };

export function ModelSources({ tool, config, readOnly, changed }: { tool: string; config: JudgeToolConfig; readOnly: boolean; changed: () => void }) {
  const presets = config.source_presets ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const preset = presets.find(p => p.kind === chosen) ?? presets[0];
  const [edited, setEdited] = useState<string | null>(null);
  const base = edited ?? preset?.base ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const removed = useRef<Removed | null>(null);
  const key = useRef<HTMLInputElement>(null);
  const sources = config.sources ?? [];

  async function run(work: () => Promise<unknown>, done: ManageNotice | null) {
    if (busy) return false;
    setBusy(true); setError('');
    try { await work(); setNotice(done); changed(); return true; }
    catch (failure) { setError(errorMessage(failure)); return false; }
    finally { setBusy(false); }
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!preset) return;
    const secret = preset.key === 'none' ? '' : key.current?.value.trim();
    const ok = await run(() => judgeTools.addSource(tool, { kind: preset.kind, base: base.trim(), ...(secret ? { key: secret } : {}) }), { message: `已加入 ${preset.label}。`, undoable: false });
    if (ok) { setEdited(null); if (key.current) key.current.value = ''; }
  }
  function remove(source: JudgeModelSource) {
    removed.current = { id: source.id, label: source.label };
    void run(() => judgeTools.removeSource(tool, source.id), { message: `已移除 ${source.label}。`, undoable: true });
  }
  function restore() {
    const last = removed.current;
    if (!last) return;
    removed.current = null;
    void run(() => judgeTools.restoreSource(tool, last.id), { message: `已復原 ${last.label}。`, undoable: false });
  }

  return <section className="settings-card settings-sources" aria-labelledby="settings-sources-title">
    <header className="settings-card-head"><h2 id="settings-sources-title">模型來源</h2></header>
    {sources.length > 0 && <ul className="settings-source-list">{sources.map(source => <li key={source.id} className="settings-source">
      <span className="settings-model-name"><b>{source.label}</b><small>{source.base}</small></span>
      <span className="settings-source-tags">
        {source.local && <Tag>本機</Tag>}
        {source.key_status === 'missing' && <Tag className="tag-warm">缺少金鑰</Tag>}
      </span>
      {!readOnly && <Button className="quiet settings-row-action" disabled={busy} aria-label={`移除 ${source.label}`} title={`移除 ${source.label}`}
        onClick={() => remove(source)}><X size={16} aria-hidden="true" /></Button>}
    </li>)}</ul>}
    {!readOnly && preset && <form className="settings-source-form" onSubmit={event => void add(event)}>
      <label>來源<select value={preset.kind} disabled={busy} onChange={event => { setChosen(event.target.value); setEdited(null); setError(''); }}>
        {presets.map(p => <option key={p.kind} value={p.kind}>{p.label}</option>)}</select></label>
      <label>網址<input type="url" required value={base} disabled={busy} placeholder="https://…/v1" spellCheck={false}
        onChange={event => setEdited(event.target.value)} /></label>
      {preset.key !== 'none' && <label>金鑰<input key={preset.kind} ref={key} type="password" autoComplete="off" disabled={busy} spellCheck={false}
        required={preset.key === 'required'} /></label>}
      <Button className="primary" type="submit" disabled={busy || !base.trim()}><Plus size={16} aria-hidden="true" />{busy ? '正在加入…' : '加入'}</Button>
    </form>}
    {error && <p role="alert" className="accent-ink">{error}</p>}
    <UndoBar notice={notice} canUndo={!!removed.current && !!notice?.undoable && !readOnly} canJudge={false} undoing={busy}
      onUndo={restore} onDismiss={() => setNotice(null)} />
  </section>;
}
