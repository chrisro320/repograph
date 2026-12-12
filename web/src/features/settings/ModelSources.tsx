import { number, t } from '../../i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Box, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import type { JudgeModel, JudgeModelSource, JudgeSourceModels, JudgeSourcePreset, JudgeToolConfig, ToolAssistantSettings } from '@contract';
import { judgeTools } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import type { ModelOrder } from './useModelOrder';

type Removed = { id: string; label: string };
type Listings = Record<string, JudgeSourceModels>;
type SourceProps = {
  source: JudgeModelSource; preset?: JudgeSourcePreset; models: JudgeModel[]; order: ModelOrder | null;
  assistant: ToolAssistantSettings | null; readOnly: boolean; busy: boolean;
  save: (base: string, key?: string) => Promise<boolean>; addModel: (model: string) => void;
  setAssistant: (model: { source: string; id: string }) => void; remove: () => void;
};

function SourceDetail({ source, preset, models, order, assistant, readOnly, busy, save, addModel, setAssistant, remove }: SourceProps) {
  const [base, setBase] = useState(source.base), [term, setTerm] = useState('');
  const [menu, setMenu] = useState(false), [manual, setManual] = useState(false), [modelId, setModelId] = useState('');
  const key = useRef<HTMLInputElement>(null);
  const invalidId = !!modelId.trim() && !/^[\w./:+-]+$/.test(modelId.trim());
  const matches = models.filter(model => `${model.label} ${model.id} ${model.is_free ? t.settings.freeModel() : t.settings.paidModel()}`.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  async function update(event: FormEvent) {
    event.preventDefault();
    const secret = key.current?.value.trim();
    if (await save(base.trim(), secret || undefined)) { if (key.current) key.current.value = ''; }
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
    <form className="settings-source-fields" onSubmit={event => void update(event)}>
      <label><span>{t.settings.baseUrl}</span><input type="url" required value={base} disabled={readOnly || busy} spellCheck={false} onChange={event => setBase(event.target.value)} /></label>
      <label><span>{t.settings.type}</span><input value={preset?.label ?? source.kind} readOnly /></label>
      {preset?.key !== 'none' && <label><span>{t.settings.apiKey}</span><input ref={key} type="password" autoComplete="new-password" disabled={readOnly || busy} spellCheck={false}
        placeholder={source.key_status === 'configured' ? '••••••••' : t.settings.notConfigured} /></label>}
      {!readOnly && <Button type="submit" disabled={busy || !!order?.busy || !base.trim()}>{t.settings.saveSource}</Button>}
    </form>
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
        {order && <label className="settings-switch"><span className="settings-switch-label">{t.settings.aiClassification}</span><input type="checkbox" role="switch" checked={order.order.includes(model.id)} disabled={readOnly || busy}
          aria-label={t.settings.addModelToOrder(model.label)} onChange={event => {
            const checked = event.target.checked;
            order.edit(current => checked ? current.includes(model.id) ? current : [...current, model.id] : current.filter(id => id !== model.id));
          }} /><span aria-hidden="true" /></label>}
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
  async function run(work: () => Promise<JudgeToolConfig>, done: ManageNotice | null) {
    if (busy) return null;
    setBusy(true); setError('');
    try { const result = await work(); changed(result); setNotice(done); void loadModels(result.sources ?? []); return result; }
    catch (failure) { setError(errorMessage(failure)); return null; }
    finally { setBusy(false); }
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
      <div className="settings-source-main">{source ? <SourceDetail key={`${source.id}:${source.base}`} source={source} preset={presets.find(item => item.kind === source.kind)} models={allModels.filter(model => model.api === source.id)}
        order={order} assistant={assistant} readOnly={readOnly} busy={busy} save={async (url, secret) => !!await run(() => judgeTools.updateSource(tool, source.id, { base: url, ...(secret ? { key: secret } : {}) }), { message: t.settings.sourceUpdated, undoable: false })}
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
