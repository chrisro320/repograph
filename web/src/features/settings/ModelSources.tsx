import { number, t } from '../../i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Box, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import type { JudgeModel, JudgeModelSource, JudgeSourceModels, JudgeSourcePreset, JudgeSourceUpdate, JudgeToolConfig, ToolAssistantSettings } from '@contract';
import { judgeTools } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Switch } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import type { ModelOrder } from './useModelOrder';

type Removed = { id: string; label: string };
type Listings = Record<string, JudgeSourceModels>;
type Field = 'base' | 'key';
type FieldStatus = { kind: 'saving' | 'saved' | 'error'; message: string } | null;
type SourceProps = {
  source: JudgeModelSource; preset?: JudgeSourcePreset; models: JudgeModel[]; order: ModelOrder | null;
  assistant: ToolAssistantSettings | null; readOnly: boolean; busy: boolean;
  save: (update: JudgeSourceUpdate) => Promise<{ base?: string; error?: string }>; addModel: (model: string) => void;
  setAssistant: (model: { source: string; id: string }) => void; remove: () => void;
};

function SourceDetail({ source, preset, models, order, assistant, readOnly, busy, save, addModel, setAssistant, remove }: SourceProps) {
  const [base, setBase] = useState(source.base), [term, setTerm] = useState('');
  const [menu, setMenu] = useState(false), [manual, setManual] = useState(false), [modelId, setModelId] = useState('');
  const [statuses, setStatuses] = useState<Record<Field, FieldStatus>>({ base: null, key: null });
  const key = useRef<HTMLInputElement>(null), draft = useRef(source.base), saved = useRef({ base: source.base, key: '' });
  const pending = useRef<Partial<Record<Field, string>>>({}), queue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (pending.current.base) return;
    if (draft.current === saved.current.base) { draft.current = source.base; setBase(source.base); }
    saved.current.base = source.base;
  }, [source.base]);
  const invalidId = !!modelId.trim() && !/^[\w./:+-]+$/.test(modelId.trim());
  const matches = models.filter(model => `${model.label} ${model.id} ${model.is_free ? t.settings.freeModel() : t.settings.paidModel()}`.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  function update(field: Field, raw: string) {
    const value = raw.trim();
    if (readOnly || field === 'key' && !value || pending.current[field] === value) return;
    if (!pending.current[field] && saved.current[field] === value) {
      if (field === 'key' && key.current) key.current.value = '';
      return;
    }
    let valid = true;
    if (field === 'base') {
      try {
        const url = new URL(value);
        valid = value.length <= 512 && /^https?:\/\//i.test(value) && !/[\s\u0000-\u001f\u007f#\\]/u.test(value)
          && ['http:', 'https:'].includes(url.protocol) && !!url.hostname && url.port !== '0' && !url.username && !url.password
          && (!saved.current.key || !value.includes(saved.current.key));
      } catch { valid = false; }
    } else valid = new TextEncoder().encode(value).length <= 4096 && !/\p{Cc}/u.test(value) && !saved.current.base.includes(value);
    if (!valid) {
      setStatuses(current => ({ ...current, [field]: { kind: 'error', message: field === 'base' ? t.settings.invalidSourceUrl : t.settings.invalidSourceKey } }));
      return;
    }
    pending.current[field] = value;
    setStatuses(current => ({ ...current, [field]: { kind: 'saving', message: t.settings.sourceSaving } }));
    queue.current = queue.current.then(async () => {
      const result = await save(field === 'base' ? { base: value } : { key: value });
      if (pending.current[field] === value) delete pending.current[field];
      if (result.error) {
        if (!pending.current[field]) setStatuses(current => ({ ...current, [field]: { kind: 'error', message: result.error! } }));
        return;
      }
      saved.current[field] = field === 'base' ? result.base ?? value : value;
      if (field === 'base' && draft.current.trim() === value) {
        draft.current = saved.current.base; setBase(saved.current.base);
      }
      if (field === 'key' && key.current?.value.trim() === value) key.current.value = '';
      if (!pending.current[field] && (field === 'base' ? draft.current === saved.current.base : !key.current?.value)) {
        setStatuses(current => ({ ...current, [field]: { kind: 'saved', message: t.settings.sourceSaved } }));
      }
    });
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!modelId.trim() || invalidId) return;
    addModel(modelId.trim()); setModelId(''); setManual(false); setTerm('');
  }
  return <div className="settings-source-detail">
    <div className="settings-source-detail-head"><h3><Box size={20} aria-hidden="true" />{source.label}</h3>
      {!readOnly && <div className="settings-source-menu"><Button className="quiet" aria-label={t.settings.sourceMenu(source.label)} aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={16} /></Button>
        {menu && <div className="settings-source-menu-items"><Button className="quiet" disabled={busy || !!order?.busy} onClick={() => { setMenu(false); remove(); }}>{t.settings.removeSource}</Button></div>}
      </div>}
    </div>
    <div className="settings-source-fields">
      <label><span>{t.settings.baseUrl}</span><input type="url" required value={base} disabled={readOnly} spellCheck={false}
        aria-invalid={statuses.base?.kind === 'error' || undefined} onChange={event => { draft.current = event.target.value; setBase(event.target.value); setStatuses(current => ({ ...current, base: null })); }}
        onBlur={event => update('base', event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); update('base', event.currentTarget.value); } }} />
        {statuses.base && <small role={statuses.base.kind === 'error' ? 'alert' : 'status'} className={statuses.base.kind === 'error' ? 'pending-ink' : undefined}>{statuses.base.message}</small>}</label>
      <label><span>{t.settings.type}</span><input value={preset?.label ?? source.kind} readOnly /></label>
      {preset?.key !== 'none' && <label><span>{t.settings.apiKey}</span><input ref={key} type="password" autoComplete="new-password" disabled={readOnly} spellCheck={false}
        aria-invalid={statuses.key?.kind === 'error' || undefined} placeholder={source.key_status === 'configured' ? '••••••••' : t.settings.notConfigured}
        onChange={() => setStatuses(current => ({ ...current, key: null }))} onBlur={event => update('key', event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); update('key', event.currentTarget.value); } }} />
        {statuses.key && <small role={statuses.key.kind === 'error' ? 'alert' : 'status'} className={statuses.key.kind === 'error' ? 'pending-ink' : undefined}>{statuses.key.message}</small>}</label>}
    </div>
    <div className="settings-source-model-head"><h4>{t.settings.modelList} <small>{number.format(models.length)}</small></h4>
      {!readOnly && (order || assistant) && <Button disabled={busy || !!order?.busy} onClick={() => setManual(!manual)}><Plus size={16} aria-hidden="true" />{t.settings.addModel}</Button>}
    </div>
    {manual && <form className="settings-manual-model" onSubmit={add}><label><span>{t.settings.modelId}</span>
      <input value={modelId} required autoFocus spellCheck={false} aria-invalid={invalidId} aria-describedby={invalidId ? `invalid-model-${source.id}` : undefined}
        onChange={event => setModelId(event.target.value)} /></label>
      <Button type="submit" disabled={busy || !modelId.trim() || invalidId}>{t.settings.add}</Button><Button type="button" className="quiet" onClick={() => setManual(false)}>{t.common.cancel}</Button>
      {invalidId && <span className="pending-ink" role="alert" id={`invalid-model-${source.id}`}>{t.settings.invalidModelId}</span>}</form>}
    <label className="settings-source-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label={t.settings.searchSourceModels(source.label)} placeholder={t.settings.searchModels} value={term} onChange={event => setTerm(event.target.value)} /></label>
    <ul className="settings-source-models">{matches.map(model => {
      const raw = model.id.slice(source.id.length + 1);
      const selected = assistant?.model?.source === source.id && assistant.model.id === raw;
      return <li key={model.id}>
        <span className="settings-model-name"><span className="settings-model-title"><b>{model.label}</b>
          {model.context_length && <small>{t.settings.modelContext(model.context_length >= 1000 ? `${Math.round(model.context_length / 1000)}K` : model.context_length)}</small>}</span>
          {model.label !== raw && <small>{raw}</small>}</span>
        {assistant && <Button className="quiet settings-assistant-pick" disabled={readOnly || busy || selected} onClick={() => setAssistant({ source: source.id, id: raw })}>{selected ? t.settings.usedByAssistant : t.settings.setAsAssistantModel}</Button>}
        {order && <Switch label={t.settings.aiClassification} motion="snappy" checked={order.order.includes(model.id)} disabled={readOnly || busy}
          aria-label={t.settings.addModelToOrder(model.label)} onChange={checked => {
            order.edit(current => checked ? current.includes(model.id) ? current : [...current, model.id] : current.filter(id => id !== model.id));
          }} />}
      </li>;
    })}</ul>
    {!matches.length && <p className="settings-no-options">{term.trim() ? t.settings.noMatchingModels : t.settings.thisSourceHasNoModels}</p>}
  </div>;
}

export function ModelSources({ tool, config, judgeModels, order, assistant, readOnly, changed, onAssistantChange }: {
  tool: string; config: JudgeToolConfig; judgeModels: JudgeModel[]; order: ModelOrder | null; assistant: ToolAssistantSettings | null;
  readOnly: boolean; changed: (config: JudgeToolConfig) => void; onAssistantChange?: (next: ToolAssistantSettings) => void;
}) {
  const [listings, setListings] = useState<Listings>({}), [selected, setSelected] = useState<string | null>(null), [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null), [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [refreshing, setRefreshing] = useState(false), [error, setError] = useState('');
  const [notice, setNotice] = useState<ManageNotice | null>(null), [manuals, setManuals] = useState<JudgeModel[]>([]);
  const removed = useRef<Removed | null>(null), key = useRef<HTMLInputElement>(null), generation = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve()), writeCount = useRef(0);
  const sources = config.sources ?? [], presets = config.source_presets ?? [];
  const preset = presets.find(item => item.kind === chosen) ?? presets[0];
  const base = edited ?? preset?.base ?? '';
  const source = sources.find(item => item.id === selected) ?? sources[0];
  const sourceKey = sources.map(item => `${item.id}\u0000${item.base}\u0000${item.key_status}`).join('\u0001');
  async function loadModels(rows: JudgeModelSource[]) {
    const request = ++generation.current;
    setRefreshing(true);
    await Promise.all(rows.map(async item => {
      try {
        const result = await judgeTools.sourceModels(tool, item.id);
        if (generation.current === request) setListings(current => ({ ...current, [item.id]: result }));
      } catch (failure) {
        if (generation.current === request) setListings(current => ({ ...current, [item.id]: { status: 'failed', models: [], error: errorMessage(failure) } }));
      }
    }));
    if (generation.current === request) setRefreshing(false);
  }
  useEffect(() => { void loadModels(sources); return () => { generation.current++; }; }, [tool, sourceKey]);
  const allModels = sources.flatMap(item => {
    const rows = listings[item.id]?.models ?? [];
    const mapped: JudgeModel[] = rows.map(row => {
      const id = `${item.id}:${row.id}`;
      const info = judgeModels.find(model => model.id === id);
      return { id, api: item.id, label: row.label || info?.label || row.id, is_free: row.is_free ?? info?.is_free ?? false,
        modalities: row.modalities ?? info?.modalities ?? ['text'], note: row.note ?? info?.note ?? null, context_length: row.context_length ?? info?.context_length };
    });
    for (const model of [...judgeModels, ...manuals]) if (model.api === item.id && !mapped.some(row => row.id === model.id)) mapped.push(model);
    if (assistant?.model?.source === item.id) {
      const id = `${item.id}:${assistant.model.id}`;
      if (!mapped.some(row => row.id === id)) mapped.push({ id, api: item.id, label: assistant.model.id, is_free: false, modalities: ['text'], note: null });
    }
    return mapped;
  });
  const status = (item: JudgeModelSource) => item.key_status !== 'missing' && listings[item.id]?.status === 'complete' ? 'ready' : 'warning';
  async function run(work: () => Promise<JudgeToolConfig>, done: ManageNotice | null | undefined, onError?: (message: string) => void) {
    writeCount.current++; setBusy(true);
    const task = writes.current.then(async () => {
      setError('');
      try {
        const result = await work(); changed(result); if (done !== undefined) setNotice(done);
        void loadModels(result.sources ?? []); return result;
      } catch (failure) {
        const message = errorMessage(failure);
        if (onError) onError(message); else setError(message);
        return null;
      }
    });
    writes.current = task.then(() => {});
    try { return await task; }
    finally { if (--writeCount.current === 0) setBusy(false); }
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!preset) return;
    const secret = preset.key === 'none' ? '' : key.current?.value.trim();
    const result = await run(() => judgeTools.addSource(tool, { kind: preset.kind, base: base.trim(), ...(secret ? { key: secret } : {}) }), { message: t.settings.sourceAdded(preset.label), undoable: false });
    if (result) {
      const added = result.sources?.find(item => !sources.some(old => old.id === item.id));
      if (added) setSelected(added.id);
      setEdited(null); setAdding(false); if (key.current) key.current.value = '';
    }
  }
  function remove(item: JudgeModelSource) {
    void run(() => judgeTools.removeSource(tool, item.id), { message: t.settings.sourceRemoved(item.label), undoable: true }).then(result => {
      if (result) { removed.current = { id: item.id, label: item.label }; setSelected(null); }
    });
  }
  function restore() {
    const last = removed.current;
    if (!last) return;
    void run(() => judgeTools.restoreSource(tool, last.id), { message: t.settings.sourceRestored(last.label), undoable: false }).then(result => {
      if (result) { removed.current = null; setSelected(last.id); }
    });
  }
  const assistantValue = assistant?.model ? JSON.stringify([assistant.model.source, assistant.model.id]) : '';
  return <section className="settings-card settings-sources" aria-label={t.settings.modelSources}>
    <header className="settings-card-head"><h2>{t.settings.modelSources}</h2><div className="settings-source-actions">
      <Button className="quiet" aria-label={t.settings.refreshAllModelSources} title={t.settings.refreshAllModelSources} disabled={refreshing} onClick={() => void loadModels(sources)}><RefreshCw size={16} aria-hidden="true" /></Button>
      {!readOnly && preset && <Button disabled={busy || !!order?.busy} onClick={() => setAdding(!adding)}><Plus size={16} aria-hidden="true" />{t.settings.addSource}</Button>}
    </div></header>
    {adding && preset && <form className="settings-source-form" data-no-key={preset.key === 'none' || undefined} onSubmit={event => void add(event)}>
      <label><span>{t.settings.sourceType}</span><select value={preset.kind} disabled={busy} onChange={event => { setChosen(event.target.value); setEdited(null); setError(''); }}>{presets.map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}</select></label>
      <label><span>{t.settings.baseUrl}</span><input type="url" required value={base} disabled={busy} placeholder="https://…/v1" spellCheck={false} onChange={event => setEdited(event.target.value)} /></label>
      {preset.key !== 'none' && <label><span>{t.settings.apiKey}</span><input key={preset.kind} ref={key} type="password" autoComplete="new-password" disabled={busy} placeholder={preset.key === 'optional' ? t.settings.optional : undefined} required={preset.key === 'required'} /></label>}
      <Button className="primary settings-source-submit" type="submit" disabled={busy || !base.trim()}>{t.settings.add}</Button>
    </form>}
    <div className="settings-source-workbench">
      <nav className="settings-source-list" aria-label={t.settings.modelSources}>{sources.map(item => <button type="button" key={item.id} className="settings-source-choice" aria-current={source?.id === item.id ? 'true' : undefined} onClick={() => { setSelected(item.id); setError(''); }}>
        <Box size={16} aria-hidden="true" /><span>{item.label}</span><span className={`settings-source-status is-${status(item)}`} role="img" aria-label={status(item) === 'ready' ? t.settings.modelListConnected : item.key_status === 'missing' ? t.settings.keyMissing : t.settings.modelListNotYetRetrieved} />
      </button>)}{!sources.length && <p className="settings-no-options">{t.settings.noSourcesAdded}</p>}</nav>
      <div className="settings-source-main">{source ? <SourceDetail key={`${tool}:${source.id}`} source={source} preset={presets.find(item => item.kind === source.kind)} models={allModels.filter(model => model.api === source.id)}
        order={order} assistant={assistant} readOnly={readOnly} busy={busy} save={async update => {
          let error = '';
          const result = await run(() => judgeTools.updateSource(tool, source.id, update), undefined, message => { error = message; });
          return result ? { base: result.sources?.find(item => item.id === source.id)?.base } : { error };
        }}
        addModel={model => {
          const id = `${source.id}:${model}`;
          if (!allModels.some(item => item.id === id)) setManuals(current => [...current, { id, api: source.id, label: model, is_free: false, modalities: ['text'], note: null }]);
          if (order) order.edit(current => current.includes(id) ? current : [...current, id], false, id);
          else if (assistant) onAssistantChange?.({ ...assistant, model: { source: source.id, id: model } });
        }} setAssistant={model => { if (assistant) onAssistantChange?.({ ...assistant, model }); }} remove={() => remove(source)} />
        : <div className="settings-source-detail settings-source-empty">{t.settings.selectOrAddAModelSource}</div>}
        {assistant && <section className="settings-assistant-settings" aria-label={t.settings.assistantModel}><h3>{t.settings.assistantModel}</h3>
          <div className="settings-assistant-fields"><label><span>{t.settings.models}</span><select disabled={readOnly || busy} value={assistantValue} onChange={event => {
            const model = event.target.value ? JSON.parse(event.target.value) as [string, string] : null;
            onAssistantChange?.({ ...assistant, model: model ? { source: model[0], id: model[1] } : null });
          }}><option value="">{t.settings.piDefault}</option>{assistant.model && !sources.some(item => item.id === assistant.model?.source) && <option value={assistantValue}>{t.settings.removedSourceModel(assistant.model.id)}</option>}
            {sources.map(item => <optgroup key={item.id} label={item.label}>{allModels.filter(model => model.api === item.id).map(model => <option key={model.id} value={JSON.stringify([item.id, model.id.slice(item.id.length + 1)])}>{model.label}</option>)}</optgroup>)}</select></label>
          <label><span>{t.settings.reasoningEffort}</span><select disabled={readOnly || busy} value={assistant.thinking ?? ''} onChange={event => onAssistantChange?.({ ...assistant, thinking: (event.target.value || null) as ToolAssistantSettings['thinking'] })}>
            <option value="">{t.settings.default}</option><option value="off">{t.settings.off}</option><option value="low">{t.settings.low}</option><option value="medium">{t.settings.medium}</option><option value="high">{t.settings.high}</option>
          </select></label></div>
        </section>}
      </div>
    </div>
    {source && listings[source.id]?.status === 'failed' && <p role="status" className="settings-help">{listings[source.id].error ?? t.settings.couldNotRetrieveModelList}</p>}
    {error && <p role="alert" className="pending-ink">{error}</p>}
    <UndoBar notice={notice} canUndo={!!removed.current && !!notice?.undoable && !readOnly} canJudge={false} undoing={busy} onUndo={restore} onDismiss={() => setNotice(null)} />
  </section>;
}
