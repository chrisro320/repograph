import { useRef, useState } from 'react';
import { Boxes, Check, ChevronDown, Layers, Plus, ShieldCheck, SquareTerminal, Upload } from 'lucide-react';
import type { PluginDetail as Detail, PackInstalled, PackState, PluginList, PluginProgram } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useMeta } from '../../api/hooks';
import { Button, Dialog } from '../../design/ui';
import { AccessNote } from '../../shared/AccessNote';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BundledChoice, Permissions, PluginDetail } from './PluginDetail';
import { packOrigin, packSource, packStatus, pluginStatus } from './pluginPresentation';
import { pathPicker } from '../../shared/pathPicker';

type DialogState = { kind: 'install' } | { kind: 'enable' | 'remove'; plugin: Detail } | { kind: 'program'; plugin: Detail; program: PluginProgram };
type Library = { name: string; content: string | null };
type PackChange = { pack: PackState; choice: boolean | null };
type Revert = { kind: 'enabled'; plugin: Detail; enabled: boolean } | { kind: 'program'; plugin: Detail; name: string; path: string | null } | { kind: 'packs'; changes: PackChange[]; target: PackState } | ({ kind: 'library' } & Library);
type Notice = ManageNotice & { revert?: Revert };

export function Plugins({ list, readOnly, project, reload }: { list: PluginList; readOnly: boolean; project: string; reload: () => void }) {
  const { meta } = useMeta();
  const [selected, select] = useState(''), [dialog, show] = useState<DialogState | null>(null);
  const [path, setPath] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [controlError, setControlError] = useState<{ key: string; message: string } | null>(null);
  const [applying, setApplying] = useState<{ name: string; enabled: boolean; before?: PluginList } | null>(null);
  const pending = useRef(false), root = useRef<HTMLDivElement>(null), packFile = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<{ content: string; message: string } | null>(null);
  const on = list.installed.filter(p => p.enabled), off = list.installed.filter(p => !p.enabled);
  const current = list.installed.find(p => p.id === selected) ?? (list.recommended_missing.includes(selected) ? undefined : on[0] ?? off[0]);
  const missing = current ? undefined : list.recommended_missing.includes(selected) ? selected : list.recommended_missing[0];
  const locked = readOnly || busy;
  const open = (next: DialogState) => { setError(''); setControlError(null); setPath(''); show(next); };
  const close = () => { if (!pending.current) show(null); };
  const focus = (id?: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(id ? `[data-plugin-toggle="${CSS.escape(id)}"]` : '[data-plugin-install]')?.focus({ preventScroll: true }));
  async function write(action: () => Promise<void>, inDialog = false, controlKey?: string) {
    if (pending.current || readOnly) return;
    pending.current = true; setBusy(true); setError(''); setControlError(null);
    try { await action(); if (inDialog) show(null); }
    catch (e) {
      const message = e instanceof RequestError ? e.message : errorMessage(e);
      if (inDialog) setError(message);
      else if (controlKey) setControlError({ key: controlKey, message });
      else setNotice({ message, tone: 'error', undoable: false });
      if (e instanceof RequestError && (e.status === 404 || e.status === 409)) reload();
    } finally { pending.current = false; setBusy(false); }
  }
  async function toggle(p: Detail, enabled: boolean, restoring = false) {
    await write(async () => {
      const result = await api.enablePlugin(p.id, { enabled, revision: p.revision });
      select(p.id); focus(p.id);
      const state = enabled ? '啟用' : '停用';
      setNotice({ message: restoring ? `已復原：「${p.name}」在本專案已${state}。` : `已在本專案${state}「${p.name}」。`, undoable: !restoring, revert: restoring ? undefined : { kind: 'enabled', plugin: result, enabled: !enabled } });
    }, !restoring && enabled, !restoring && !enabled ? `plugin:${p.id}` : undefined);
  }
  async function setProgram(p: Detail, program: PluginProgram, next: string | null, restoring = false) {
    await write(async () => {
      const result = next === null ? await api.clearPluginProgram(p.id, program.name) : await api.setPluginProgram(p.id, program.name, { path: next });
      const now = result.programs.find(item => item.name === program.name);
      const change = next !== null ? `改用 ${now?.path ?? next} 執行 ${program.name}` : `的 ${program.name} 改回自動尋找${now?.path ? `（${now.path}）` : '，目前找不到這個程式'}`;
      setNotice({ message: `${restoring ? '已復原：' : ''}「${p.name}」${change}。`, undoable: !restoring,
        revert: restoring ? undefined : { kind: 'program', plugin: result, name: program.name, path: program.custom ? program.path : null } });
    }, !restoring && next !== null);
  }
  async function changePacks(changes: PackChange[], target: PackState, restoring = false) {
    if (pending.current || readOnly) return;
    pending.current = true; setBusy(true); setControlError(null);
    const desired = changes.find(change => change.pack.name === target.name)?.choice ?? target.project_default;
    setApplying({ name: target.name, enabled: desired });
    const applied: PackChange[] = [];
    let states = list.packs;
    try {
      for (const { pack, choice } of changes) {
        const before = states.find(item => item.name === pack.name) ?? pack;
        states = await api.choosePack(pack.name, { choice });
        applied.push({ pack: before, choice: before.choice });
      }
      const now = states.find(item => item.name === target.name) ?? target;
      if (!restoring && !desired && now.enabled) throw new Error(`「${target.label}」仍由其他規則包使用。`);
      setApplying({ name: target.name, enabled: now.enabled, before: list });
      const state = now.enabled ? '啟用' : '停用';
      const message = restoring ? `已復原「${target.label}」及相關規則包。`
        : changes.length > 1 ? `已一併停用「${target.label}」及使用它的規則包。`
        : `已在本專案${state}「${target.label}」，索引已依新規則更新。`;
      setNotice({ message, undoable: !restoring, revert: restoring ? undefined : { kind: 'packs', changes: applied.reverse(), target } });
    } catch (e) {
      let rollbackError = '';
      for (const { pack, choice } of applied.reverse()) {
        try { await api.choosePack(pack.name, { choice }); }
        catch (failure) { rollbackError ||= failure instanceof RequestError ? failure.message : errorMessage(failure); }
      }
      setApplying(null);
      const message = e instanceof RequestError ? e.message : errorMessage(e);
      setControlError({ key: `pack:${target.name}`, message: rollbackError ? `${message}；部分變更無法復原：${rollbackError}` : message });
      reload();
    } finally { pending.current = false; setBusy(false); }
  }
  const packOn = (p: PackState) => applying?.name === p.name && (!applying.before || applying.before === list) ? applying.enabled : p.enabled;
  function requestPack(p: PackState) {
    if (locked) return;
    const next = !packOn(p);
    if (next || !p.required_by.length) {
      void changePacks([{ pack: p, choice: next === p.project_default ? null : next }], p);
      return;
    }
    const chain: PackState[] = [], visited = new Set<string>(), active = new Set<string>();
    function visit(pack: PackState) {
      if (active.has(pack.name)) throw new Error('規則包的依賴形成循環。');
      if (visited.has(pack.name)) return;
      active.add(pack.name);
      for (const name of pack.required_by) {
        const dependent = list.packs.find(item => item.name === name);
        if (!dependent) throw new Error(`找不到使用此規則包的「${name}」。`);
        visit(dependent);
      }
      active.delete(pack.name); visited.add(pack.name); chain.push(pack);
    }
    try {
      visit(p);
      void changePacks(chain.map(pack => ({ pack, choice: pack.project_default ? false : null })), p);
    } catch (failure) { setControlError({ key: `pack:${p.name}`, message: errorMessage(failure) }); }
  }
  async function library(action: () => Promise<{ restore: Library; message: string }>, restoring = false, importing?: string) {
    if (pending.current || readOnly) return;
    pending.current = true; setBusy(true);
    try {
      const { restore, message } = await action();
      setReplacing(null);
      setNotice({ message, undoable: !restoring, revert: restoring ? undefined : { kind: 'library', ...restore } });
    } catch (e) {
      const message = e instanceof RequestError ? e.message : errorMessage(e);
      if (importing !== undefined && e instanceof RequestError && e.status === 409) setReplacing({ content: importing, message });
      else { setReplacing(null); setNotice({ message, tone: 'error', undoable: false }); }
    } finally { pending.current = false; setBusy(false); }
  }
  const installed = (item: PackInstalled, verb: string) => ({ restore: { name: item.name, content: item.previous }, message: `${verb}「${item.label}」：${item.path}` });
  function importPack(content: string, replace = false) {
    void library(async () => installed((await api.installPack({ content, replace })).item, replace ? '已取代你的規則包' : '已加入你的規則包'), false, replace ? undefined : content);
  }
  function removePack(p: PackState) {
    void library(async () => ({ restore: { name: p.name, content: (await api.removePack(p.name)).item.content }, message: `已從你的規則包移除「${p.label}」。` }));
  }
  function copyPack(p: PackState) {
    void library(async () => installed((await api.copyPack(p.name)).item, '已複製到你的規則包'));
  }
  function restoreLibrary({ name, content }: Library) {
    void library(async () => {
      if (content === null) await api.removePack(name);
      else await api.installPack({ content, replace: true });
      return { restore: { name, content: null }, message: `已復原你的規則包「${name}」。` };
    }, true);
  }
  function revert(change: Revert) {
    if (change.kind === 'library') { restoreLibrary(change); return; }
    if (change.kind === 'packs') { void changePacks(change.changes, change.target, true); return; }
    if (change.kind === 'enabled') { void toggle(change.plugin, change.enabled, true); return; }
    const program = change.plugin.programs.find(item => item.name === change.name);
    if (program) void setProgram(change.plugin, program, change.path, true);
  }
  function requestToggle(p: Detail) { if (!locked) { select(p.id); if (p.enabled) void toggle(p, false); else open({ kind: 'enable', plugin: p }); } }
  const beginInstall = () => open({ kind: 'install' });
  function chooseProgram(p: Detail, program: PluginProgram) { open({ kind: 'program', plugin: p, program }); setPath(program.custom && program.path ? program.path : ''); }
  async function browse(kind: 'plugin' | 'program') {
    try { const picked = await pathPicker?.(kind); if (picked) setPath(picked); }
    catch (e) { setError(errorMessage(e)); }
  }
  function install(folder: string, controlKey?: string) { void write(async () => {
    const result = await api.installPlugin({ path: folder }); select(result.id); focus(result.id);
    setNotice({ message: result.enabled ? `已更新「${result.name}」，本專案繼續使用。` : `已安裝「${result.name}」，尚未在本專案啟用。`, undoable: false });
  }, dialog?.kind === 'install', controlKey); }
  function remove(p: Detail) { void write(async () => {
    await api.removePlugin(p.id); focus(); setNotice({ message: `已移除「${p.name}」。`, undoable: false });
  }, true); }
  function rollback(p: Detail) { void write(async () => {
    const restored = await api.rollbackPlugin(p.id, { revision: p.revision });
    setNotice({ message: `「${p.name}」已回到 ${restored.version} 版${restored.enabled ? '。' : '，目前未啟用。'}`, undoable: false });
  }); }
  function group(title: string, rows: Detail[] | string[]) {
    return <section className="plugin-group" aria-label={title}><h3>{title} <span>{rows.length}</span></h3><ul>{rows.map(row => {
      const p = typeof row === 'string' ? undefined : row, id = typeof row === 'string' ? row : row.id;
      const name = p?.name ?? id, active = id === (current?.id ?? missing);
      const bundled = list.bundled.find(item => item.id === id);
      const issue = controlError?.key === `plugin:${id}` ? controlError.message : null;
      return <li key={id} className="plugin-row" data-flip={id} data-selected={active || undefined}>
        <button className="plugin-row-main" type="button" data-row-primary onClick={() => select(id)} aria-pressed={active} aria-label={`查看${name}的詳情`}><b>{name}</b>{p?.description && <span>{p.description}</span>}</button>
        <div className="plugin-control-stack"><div className="plugin-controls">
          <span className="plugin-state" data-tone={p?.enabled ? p.last_result?.ok === false ? 'warn' : 'on' : undefined}>{p ? pluginStatus(p) : '未安裝'}</span>
          {p ? <button type="button" role="switch" data-plugin-toggle={id} aria-label={`${name}：本專案開關`} aria-checked={p.enabled} disabled={locked} onClick={() => requestToggle(p)}><span>{p.enabled && <Check size={14} strokeWidth={2.5} />}</span></button>
            : <Button className="quiet" disabled={locked} aria-label={`安裝 ${name}`} onClick={() => { select(id); if (bundled) install(bundled.path, `plugin:${id}`); else beginInstall(); }}>安裝</Button>}
        </div>{issue && <small className="plugin-control-error" role="alert">{issue}</small>}</div>
      </li>;
    })}</ul></section>;
  }
  return <div className="plugin-workspace" ref={root}><header className="plugin-heading"><h2>本專案外掛</h2><Button className="primary" disabled={locked} data-plugin-install onClick={beginInstall}><Plus size={16} />安裝外掛…</Button></header>
    <AccessNote meta={meta && readOnly && !meta.read_only ? { ...meta, read_only: true } : meta} className="plugin-warning" />
    {list.warning && <p className="plugin-warning" role="status">{list.warning} <Button className="quiet" onClick={reload}>重新讀取</Button></p>}
    <div className="plugin-columns"><SlidingSelection look="ring" className="plugin-inventory" options=".plugin-row" reflow=".plugin-row">{group('本專案已啟用', on)}{group('已安裝未啟用', off)}{group('本專案建議但未安裝', list.recommended_missing)}
      <details className="plugin-packs"><summary><Layers size={16} /><b>規則包</b><span>已啟用 {list.packs.filter(packOn).length} / {list.packs.length}</span><ChevronDown size={16} /></summary>
        <div className="pack-library">
          <Button className="quiet" disabled={locked} onClick={() => packFile.current?.click()}><Upload size={16} />匯入規則包…</Button>
          <input ref={packFile} type="file" accept=".toml" hidden disabled={locked} onChange={async event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) importPack(await file.text()); }} /></div>
        <ul>{list.packs.map(p => {
        const checked = packOn(p), working = applying?.name === p.name && !applying.before;
        const parents = p.required_by.map(name => `「${list.packs.find(item => item.name === name)?.label ?? name}」`).join('、');
        const issue = controlError?.key === `pack:${p.name}` ? controlError.message : null;
        return <li key={p.name}><div><b>{p.label}</b><small>{p.description}</small>{!parents && <small>{packOrigin(p, list.packs)}</small>}
          <small className="pack-source">{packSource(p)}<code title={p.path}>{p.path}</code><button type="button" className="pack-action" disabled={locked}
            onClick={() => p.source === 'user' ? removePack(p) : copyPack(p)}>{p.source === 'user' ? '移除' : '複製到你的規則包'}</button></small></div>
          <div className="plugin-control-stack">
            {parents && <small>由{parents}使用中</small>}
            <div className="plugin-controls"><span className="plugin-state" data-tone={checked ? 'on' : undefined}>{packStatus(p, checked, working)}</span><button type="button" role="switch" aria-label={`${p.label}：本專案開關`} aria-checked={checked} aria-busy={working || undefined} disabled={locked} onClick={() => requestPack(p)}><span>{checked && <Check size={14} strokeWidth={2.5} />}</span></button></div>
            {parents && checked && <button type="button" className="inline-link" disabled={locked} onClick={() => requestPack(p)}>一併停用</button>}
            {issue && <small className="plugin-control-error" role="alert">{issue}</small>}
          </div></li>;
      })}</ul></details>
    </SlidingSelection><PluginDetail plugin={current} missing={missing} bundled={list.bundled.find(p => p.id === missing)} locked={locked} install={beginInstall} installBundle={install} remove={() => current && open({ kind: 'remove', plugin: current })} rollback={() => current && rollback(current)} enable={() => current && requestToggle(current)}
      chooseProgram={program => current && chooseProgram(current, program)} clearProgram={program => { if (current) void setProgram(current, program, null); }} /></div>
    {dialog && <Dialog open title={dialog.kind === 'install' ? '安裝外掛' : dialog.kind === 'enable' ? `啟用「${dialog.plugin.name}」？` : dialog.kind === 'program' ? `指定 ${dialog.program.name} 的位置` : `移除「${dialog.plugin.name}」？`} onClose={close}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); if (dialog.kind === 'install') { if (path.trim()) install(path.trim()); else setError('請選擇外掛資料夾'); } else if (dialog.kind === 'enable') void toggle(dialog.plugin, true); else if (dialog.kind === 'program') { if (path.trim()) void setProgram(dialog.plugin, dialog.program, path.trim()); else setError('請選擇程式位置'); } else remove(dialog.plugin); }}>
        {dialog.kind === 'install' ? <>{list.bundled.length > 0 && <section aria-label="內附外掛"><h3>內附外掛</h3>{list.bundled.map(item => <BundledChoice key={item.id} item={item} locked={locked} install={install} />)}</section>}
          <label>外掛資料夾{pathPicker ? <><Button onClick={() => void browse('plugin')} disabled={locked}>選擇資料夾…</Button><span className="plugin-path">{path || '尚未選擇資料夾'}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder="輸入完整資料夾路徑" autoComplete="off" spellCheck={false} />}</label></>
          : dialog.kind === 'program' ? <><p><SquareTerminal size={20} />{dialog.program.name} 執行檔位置（套用至所有專案，需位於專案外）</p><label>程式位置{pathPicker ? <><Button onClick={() => void browse('program')} disabled={locked}>選擇程式…</Button><span className="plugin-path">{path || '尚未選擇程式'}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder={`例如 /usr/local/bin/${dialog.program.name}`} autoComplete="off" spellCheck={false} />}</label></>
          : dialog.kind === 'enable' ? <><p><ShieldCheck size={20} />僅於「{project}」啟用</p><div className="plugin-consent"><strong>{dialog.plugin.description}</strong><small>作者：{dialog.plugin.author ?? '未提供'}（未驗證）</small><Permissions plugin={dialog.plugin} /></div></> : <p><Boxes size={20} />所有專案將無法使用這個外掛。</p>}
        {error && <p role="alert" className="plugin-warning">{error}</p>}<footer><Button onClick={close} disabled={busy}>取消</Button><Button type="submit" className="primary" disabled={locked}>{busy ? '正在處理…' : dialog.kind === 'enable' ? '在本專案啟用' : dialog.kind === 'install' ? '安裝' : dialog.kind === 'program' ? '改用這個程式' : '移除外掛'}</Button></footer>
      </form></Dialog>}
    {replacing && <Dialog open title="取代你的規則包？" onClose={() => { if (!busy) setReplacing(null); }}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); importPack(replacing.content, true); }}>
        <p><Layers size={20} />{replacing.message}取代後，這台電腦上用到它的專案都會改用新內容。</p>
        <footer><Button onClick={() => setReplacing(null)} disabled={busy}>取消</Button><Button type="submit" className="primary" disabled={locked}>{busy ? '正在處理…' : '取代'}</Button></footer>
      </form></Dialog>}
    <UndoBar notice={notice} canJudge={false} canUndo={!locked && !!notice?.revert && !dialog && !replacing} undoing={busy} onDismiss={() => setNotice(null)} onUndo={() => { if (notice?.revert) revert(notice.revert); }} />
  </div>;
}
