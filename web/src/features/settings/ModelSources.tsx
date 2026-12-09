import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Box, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import type { JudgeModel, JudgeModelSource, JudgeSourceModels, JudgeSourcePreset, JudgeToolConfig, ToolAssistantSettings } from '@contract';
import { judgeTools } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { Price } from './ModelPicker';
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
  const matches = models.filter(model => `${model.label} ${model.id} ${model.is_free ? '免費' : '付費'}`.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  async function update(event: FormEvent) {
    event.preventDefault();
    const secret = key.current?.value.trim();
    if (await save(base.trim(), secret || undefined)) { if (key.current) key.current.value = ''; }
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!/^[\w./:+-]+$/.test(modelId.trim())) return;
    addModel(modelId.trim()); setModelId(''); setManual(false);
  }
  return <div className="settings-source-detail">
    <div className="settings-source-detail-head"><h3><Box size={20} aria-hidden="true" />{source.label}</h3>
      {!readOnly && <div className="settings-source-menu"><Button className="quiet" aria-label={`${source.label} 的選單`} aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={16} /></Button>
        {menu && <div className="settings-source-menu-items"><Button className="quiet" disabled={busy || !!order?.busy} onClick={() => { setMenu(false); remove(); }}>移除來源</Button></div>}
      </div>}
    </div>
    <form className="settings-source-fields" onSubmit={event => void update(event)}>
      <label><span>Base URL</span><input type="url" required value={base} disabled={readOnly || busy} spellCheck={false} onChange={event => setBase(event.target.value)} /></label>
      <label><span>種類</span><input value={preset?.label ?? source.kind} readOnly /></label>
      {preset?.key !== 'none' && <label><span>API 金鑰</span><input ref={key} type="password" autoComplete="new-password" disabled={readOnly || busy} spellCheck={false}
        placeholder={source.key_status === 'configured' ? '••••••••' : '尚未設定'} /></label>}
      {!readOnly && <Button type="submit" disabled={busy || !!order?.busy || !base.trim()}>儲存來源</Button>}
    </form>
    <div className="settings-source-model-head"><h4>模型列表 <small>{models.length}</small></h4>
      {!readOnly && (order || assistant) && <Button disabled={busy || !!order?.busy} onClick={() => setManual(!manual)}><Plus size={16} aria-hidden="true" />新增模型</Button>}
    </div>
    {manual && <form className="settings-manual-model" onSubmit={add}><label><span>模型識別碼</span><input value={modelId} required autoFocus spellCheck={false} onChange={event => setModelId(event.target.value)} /></label>
      <Button type="submit" disabled={busy || !modelId.trim()}>加入</Button><Button type="button" className="quiet" onClick={() => setManual(false)}>取消</Button></form>}
    <label className="settings-source-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label={`搜尋 ${source.label} 的模型`} placeholder="搜尋模型" value={term} onChange={event => setTerm(event.target.value)} /></label>
    <ul className="settings-source-models">{matches.map(model => {
      const raw = model.id.slice(source.id.length + 1);
      const selected = assistant?.model?.source === source.id && assistant.model.id === raw;
      return <li key={model.id}>
        <span className="settings-model-name"><span className="settings-model-title"><b>{model.label}</b><Price model={model} />
          {model.context_length && <small>{model.context_length >= 1000 ? `${Math.round(model.context_length / 1000)}K` : model.context_length} 上下文</small>}</span>
          {model.label !== raw && <small>{raw}</small>}{model.note && model.note !== '查不到價格' && <small className="settings-billing">{model.note}</small>}</span>
        {assistant && <Button className="quiet settings-assistant-pick" disabled={readOnly || busy || selected} onClick={() => setAssistant({ source: source.id, id: raw })}>{selected ? '助理使用中' : '設為助理模型'}</Button>}
        {order && <label className="settings-switch"><span className="settings-switch-label">判讀</span><input type="checkbox" role="switch" checked={order.order.includes(model.id)} disabled={readOnly || busy}
          aria-label={`${model.label} 加入判讀順序`} onChange={event => {
            const checked = event.target.checked;
            order.edit(current => checked ? current.includes(model.id) ? current : [...current, model.id] : current.filter(id => id !== model.id));
          }} /><span aria-hidden="true" /></label>}
      </li>;
    })}</ul>
    {!matches.length && <p className="settings-no-options">{term.trim() ? '沒有符合的模型。' : '這個來源沒有模型。'}</p>}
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
      if (!mapped.some(row => row.id === id)) mapped.push({ id, api: item.id, label: assistant.model.id, is_free: false, modalities: ['text'], note: '查不到價格' });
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
    const result = await run(() => judgeTools.addSource(tool, { kind: preset.kind, base: base.trim(), ...(secret ? { key: secret } : {}) }), { message: `已加入 ${preset.label}。`, undoable: false });
    if (result) {
      const added = result.sources?.find(item => !sources.some(old => old.id === item.id));
      if (added) setSelected(added.id);
      setEdited(null); setAdding(false); if (key.current) key.current.value = '';
    }
  }
  function remove(item: JudgeModelSource) {
    void run(() => judgeTools.removeSource(tool, item.id), { message: `已移除 ${item.label}。`, undoable: true }).then(result => {
      if (result) { removed.current = { id: item.id, label: item.label }; setSelected(null); }
    });
  }
  function restore() {
    const last = removed.current;
    if (!last) return;
    void run(() => judgeTools.restoreSource(tool, last.id), { message: `已復原 ${last.label}。`, undoable: false }).then(result => {
      if (result) { removed.current = null; setSelected(last.id); }
    });
  }
  const assistantValue = assistant?.model ? JSON.stringify([assistant.model.source, assistant.model.id]) : '';
  return <section className="settings-card settings-sources" aria-label="模型來源">
    <header className="settings-card-head"><h2>模型來源</h2><div className="settings-source-actions">
      <Button className="quiet" aria-label="重新整理所有模型來源" title="重新整理所有模型來源" disabled={refreshing} onClick={() => void loadModels(sources)}><RefreshCw size={16} aria-hidden="true" /></Button>
      {!readOnly && preset && <Button disabled={busy || !!order?.busy} onClick={() => setAdding(!adding)}><Plus size={16} aria-hidden="true" />新增來源</Button>}
    </div></header>
    {adding && preset && <form className="settings-source-form" data-no-key={preset.key === 'none' || undefined} onSubmit={event => void add(event)}>
      <label><span>來源種類</span><select value={preset.kind} disabled={busy} onChange={event => { setChosen(event.target.value); setEdited(null); setError(''); }}>{presets.map(item => <option key={item.kind} value={item.kind}>{item.label}</option>)}</select></label>
      <label><span>Base URL</span><input type="url" required value={base} disabled={busy} placeholder="https://…/v1" spellCheck={false} onChange={event => setEdited(event.target.value)} /></label>
      {preset.key !== 'none' && <label><span>API 金鑰</span><input key={preset.kind} ref={key} type="password" autoComplete="new-password" disabled={busy} placeholder={preset.key === 'optional' ? '選填' : undefined} required={preset.key === 'required'} /></label>}
      <Button className="primary settings-source-submit" type="submit" disabled={busy || !base.trim()}>加入</Button>
    </form>}
    <div className="settings-source-workbench">
      <nav className="settings-source-list" aria-label="模型來源">{sources.map(item => <button type="button" key={item.id} className="settings-source-choice" aria-current={source?.id === item.id ? 'true' : undefined} onClick={() => { setSelected(item.id); setError(''); }}>
        <Box size={16} aria-hidden="true" /><span>{item.label}</span><span className={`settings-source-status is-${status(item)}`} role="img" aria-label={status(item) === 'ready' ? '清單已連線' : item.key_status === 'missing' ? '缺少金鑰' : '清單尚未取得'} />
      </button>)}{!sources.length && <p className="settings-no-options">尚未加入來源</p>}</nav>
      <div className="settings-source-main">{source ? <SourceDetail key={`${source.id}:${source.base}`} source={source} preset={presets.find(item => item.kind === source.kind)} models={allModels.filter(model => model.api === source.id)}
        order={order} assistant={assistant} readOnly={readOnly} busy={busy} save={async (url, secret) => !!await run(() => judgeTools.updateSource(tool, source.id, { base: url, ...(secret ? { key: secret } : {}) }), { message: '已更新來源。', undoable: false })}
        addModel={model => {
          const id = `${source.id}:${model}`;
          if (!allModels.some(item => item.id === id)) setManuals(current => [...current, { id, api: source.id, label: model, is_free: false, modalities: ['text'], note: '查不到價格' }]);
          if (order) order.edit(current => current.includes(id) ? current : [...current, id], false, id);
          else if (assistant) onAssistantChange?.({ ...assistant, model: { source: source.id, id: model } });
        }} setAssistant={model => { if (assistant) onAssistantChange?.({ ...assistant, model }); }} remove={() => remove(source)} />
        : <div className="settings-source-detail settings-source-empty">選擇或新增模型來源</div>}
        {assistant && <section className="settings-assistant-settings" aria-label="助理模型"><h3>助理模型</h3>
          <div className="settings-assistant-fields"><label><span>模型</span><select disabled={readOnly || busy} value={assistantValue} onChange={event => {
            const model = event.target.value ? JSON.parse(event.target.value) as [string, string] : null;
            onAssistantChange?.({ ...assistant, model: model ? { source: model[0], id: model[1] } : null });
          }}><option value="">Pi 預設</option>{assistant.model && !sources.some(item => item.id === assistant.model?.source) && <option value={assistantValue}>{assistant.model.id}（來源已移除）</option>}
            {sources.map(item => <optgroup key={item.id} label={item.label}>{allModels.filter(model => model.api === item.id).map(model => <option key={model.id} value={JSON.stringify([item.id, model.id.slice(item.id.length + 1)])}>{model.label}</option>)}</optgroup>)}</select></label>
          <label><span>推理強度</span><select disabled={readOnly || busy} value={assistant.thinking ?? ''} onChange={event => onAssistantChange?.({ ...assistant, thinking: (event.target.value || null) as ToolAssistantSettings['thinking'] })}>
            <option value="">預設</option><option value="off">關閉</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option>
          </select></label></div>
        </section>}
      </div>
    </div>
    {source && listings[source.id]?.status === 'failed' && <p role="status" className="settings-help">{listings[source.id].error ?? '無法取得模型清單。'}</p>}
    {error && <p role="alert" className="accent-ink">{error}</p>}
    <UndoBar notice={notice} canUndo={!!removed.current && !!notice?.undoable && !readOnly} canJudge={false} undoing={busy} onUndo={restore} onDismiss={() => setNotice(null)} />
  </section>;
}
