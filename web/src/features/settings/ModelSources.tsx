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
    {sources.length > 0 && <ul className="settings-source-list" aria-label="已加入的模型來源">{sources.map(source => <li key={source.id} className="select-row settings-source">
      <span className="settings-model-name">
        <span className="settings-model-title">
          <b>{source.label}</b>
          {source.local && <Tag>本機</Tag>}
          {source.key_status === 'missing' && <Tag className="tag-warm">缺少金鑰</Tag>}
        </span>
        <small>{source.base}</small>
      </span>
      {!readOnly && <div className="settings-row-actions">
        <Button className="quiet settings-row-action" disabled={busy} aria-label={`移除 ${source.label}`} title={`移除 ${source.label}`}
          onClick={() => remove(source)}><X size={16} aria-hidden="true" /></Button>
      </div>}
    </li>)}</ul>}
    {!readOnly && preset && <form className="settings-source-form" data-no-key={preset.key === 'none' || undefined} onSubmit={event => void add(event)}>
      <label><span>來源</span><select value={preset.kind} disabled={busy} onChange={event => { setChosen(event.target.value); setEdited(null); setError(''); }}>
        {presets.map(p => <option key={p.kind} value={p.kind}>{p.label}</option>)}</select></label>
      <label><span>網址</span><input type="url" required value={base} disabled={busy} placeholder="https://…/v1" spellCheck={false}
        onChange={event => setEdited(event.target.value)} /></label>
      {preset.key !== 'none' && <label><span>金鑰</span><input key={preset.kind} ref={key} type="password" autoComplete="off" disabled={busy} spellCheck={false}
        placeholder={preset.key === 'optional' ? '選填' : undefined} required={preset.key === 'required'} /></label>}
      <Button className="primary settings-source-submit" type="submit" disabled={busy || !base.trim()}><Plus size={16} aria-hidden="true" />{busy ? '正在加入…' : '加入'}</Button>
    </form>}
    {error && <p role="alert" className="accent-ink">{error}</p>}
    <UndoBar notice={notice} canUndo={!!removed.current && !!notice?.undoable && !readOnly} canJudge={false} undoing={busy}
      onUndo={restore} onDismiss={() => setNotice(null)} />
  </section>;
}
