import { useRef, useState } from 'react';
import { Boxes, Check, ChevronDown, FolderOpen, Layers, Plus, ShieldCheck, SquareTerminal, Upload } from 'lucide-react';
import type { PluginDetail as Detail, PackInstalled, PackState, PluginList, PluginProgram } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Dialog } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BundledChoice, Permissions, PluginDetail } from './PluginDetail';
import { packOrigin, packSource, packStatus, pluginStatus } from './pluginPresentation';
import { pathPicker } from '../../shared/pathPicker';

type DialogState = { kind: 'install' } | { kind: 'enable' | 'remove'; plugin: Detail } | { kind: 'program'; plugin: Detail; program: PluginProgram };
type Library = { name: string; content: string | null };
type Revert = { kind: 'enabled'; plugin: Detail; enabled: boolean } | { kind: 'program'; plugin: Detail; name: string; path: string | null } | { kind: 'pack'; pack: PackState; choice: boolean | null } | ({ kind: 'library' } & Library);
type Notice = ManageNotice & { revert?: Revert };

export function Plugins({ list, readOnly, project, reload }: { list: PluginList; readOnly: boolean; project: string; reload: () => void }) {
  const [selected, select] = useState(''), [dialog, show] = useState<DialogState | null>(null);
  const [path, setPath] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [applying, setApplying] = useState<{ name: string; enabled: boolean; before?: PluginList } | null>(null);
  const pending = useRef(false), root = useRef<HTMLDivElement>(null), packFile = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<{ content: string; message: string } | null>(null);
  const on = list.installed.filter(p => p.enabled), off = list.installed.filter(p => !p.enabled);
  const current = list.installed.find(p => p.id === selected) ?? (list.recommended_missing.includes(selected) ? undefined : on[0] ?? off[0]);
  const missing = current ? undefined : list.recommended_missing.includes(selected) ? selected : list.recommended_missing[0];
  const locked = readOnly || busy;
  const open = (next: DialogState) => { setError(''); setPath(''); show(next); };
  const close = () => { if (!pending.current) show(null); };
  const focus = (id?: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(id ? `[data-plugin-toggle="${CSS.escape(id)}"]` : '[data-plugin-install]')?.focus({ preventScroll: true }));
  async function write(action: () => Promise<void>, inDialog = false) {
    if (pending.current || readOnly) return;
    pending.current = true; setBusy(true); setError('');
    try { await action(); if (inDialog) show(null); }
    catch (e) {
      const message = e instanceof RequestError ? e.message : errorMessage(e);
      if (inDialog) setError(message); else setNotice({ message, tone: 'error', undoable: false });
      if (e instanceof RequestError && (e.status === 404 || e.status === 409)) reload();
    } finally { pending.current = false; setBusy(false); }
  }
  async function toggle(p: Detail, enabled: boolean, restoring = false) {
    await write(async () => {
      const result = await api.enablePlugin(p.id, { enabled, revision: p.revision });
      select(p.id); focus(p.id);
      const state = enabled ? '啟用' : '停用';
      setNotice({ message: restoring ? `已復原：「${p.name}」在本專案已${state}。` : `已在本專案${state}「${p.name}」。`, undoable: !restoring, revert: restoring ? undefined : { kind: 'enabled', plugin: result, enabled: !enabled } });
    }, !restoring && enabled);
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
  async function choosePack(p: PackState, choice: boolean | null, restoring = false) {
    if (pending.current || readOnly) return;
    pending.current = true;
    setApplying({ name: p.name, enabled: choice ?? p.project_default });
    try {
      const now = (await api.choosePack(p.name, { choice })).find(item => item.name === p.name) ?? p;
      setApplying({ name: p.name, enabled: now.enabled, before: list });
      const state = now.enabled ? '啟用' : '停用';
      setNotice({ message: restoring ? `已復原：「${p.label}」在本專案已${state}。` : `已在本專案${state}「${p.label}」，索引已依新規則更新。`, undoable: !restoring,
        revert: restoring ? undefined : { kind: 'pack', pack: now, choice: p.choice } });
    } catch (e) {
      setApplying(null);
      setNotice({ message: e instanceof RequestError ? e.message : errorMessage(e), tone: 'error', undoable: false });
      if (e instanceof RequestError && e.status === 404) reload();
    } finally { pending.current = false; }
  }
  const packOn = (p: PackState) => applying?.name === p.name && (!applying.before || applying.before === list) ? applying.enabled : p.enabled;
  function requestPack(p: PackState) {
    if (locked || p.required_by.length) return;
    const next = !packOn(p);
    void choosePack(p, next === p.project_default ? null : next);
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
    void library(async () => installed((await api.copyPack(p.name)).item, '已複製到你的規則包，可用文字編輯器修改'));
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
    if (change.kind === 'pack') { void choosePack(change.pack, change.choice, true); return; }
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
  function install(folder: string) { void write(async () => {
    const result = await api.installPlugin({ path: folder }); select(result.id); focus(result.id);
    setNotice({ message: result.enabled ? `已更新「${result.name}」，本專案繼續使用。` : `已安裝「${result.name}」，尚未在本專案啟用。`, undoable: false });
  }, dialog?.kind === 'install'); }
  function remove(p: Detail) { void write(async () => {
    await api.removePlugin(p.id); focus(); setNotice({ message: `已移除「${p.name}」，原資料夾和設定仍保留。`, undoable: false });
  }, true); }
  function rollback(p: Detail) { void write(async () => {
    const restored = await api.rollbackPlugin(p.id, { revision: p.revision });
    setNotice({ message: `「${p.name}」已回到 ${restored.version} 版${restored.enabled ? '。' : '，目前未啟用。'}`, undoable: false });
  }); }
  function group(title: string, rows: Detail[] | string[], empty: string) {
    return <section className="plugin-group" aria-label={title}><h3>{title} <span>{rows.length}</span>{!rows.length && <small className="plugin-group-empty">{empty}</small>}</h3><ul>{rows.map(row => {
      const p = typeof row === 'string' ? undefined : row, id = typeof row === 'string' ? row : row.id;
      const name = p?.name ?? id, active = id === (current?.id ?? missing);
      return <li key={id} className="plugin-row" data-flip={id} data-selected={active || undefined}><button className="plugin-row-main" type="button" data-row-primary onClick={() => select(id)} aria-pressed={active} aria-label={`查看${name}的詳情`}><b>{name}</b><span>{p?.description ?? '專案建議使用，尚未安裝到這台電腦。'}</span></button><div className="plugin-controls"><span className="plugin-state" data-tone={p?.enabled ? p.last_result?.ok === false ? 'warn' : 'on' : undefined}>{p ? pluginStatus(p) : '未安裝'}</span><button type="button" role="switch" data-plugin-toggle={id} aria-label={`${name}：本專案開關`} aria-checked={!!p?.enabled} disabled={locked || !p} onClick={() => p && requestToggle(p)}><span>{p?.enabled && <Check size={14} strokeWidth={2.5} />}</span></button></div></li>;
    })}</ul></section>;
  }
  return <div className="plugin-workspace" ref={root}><header className="plugin-heading"><div><h2>本專案外掛</h2><p>安裝在這台電腦，開關只影響「{project}」。</p></div><Button className="primary" disabled={locked} data-plugin-install onClick={beginInstall}><Plus size={16} />安裝外掛…</Button></header>
    {readOnly && <p className="plugin-warning">目前為唯讀模式，只能查看外掛與設定。</p>}{list.warning && <p className="plugin-warning" role="status">{list.warning} <Button className="quiet" onClick={reload}>重新讀取</Button></p>}
    <div className="plugin-columns"><SlidingSelection look="ring" className="plugin-inventory" options=".plugin-row" reflow=".plugin-row">{group('本專案已啟用', on, '這個專案還沒有啟用外掛。')}{group('已安裝未啟用', off, '沒有其他已安裝的外掛。')}{group('本專案建議但未安裝', list.recommended_missing, '專案沒有其他待安裝的建議。')}
      <details className="plugin-packs"><summary><Layers size={16} /><b>規則包</b><span>已啟用 {list.packs.filter(packOn).length} / {list.packs.length}</span><ChevronDown size={16} /></summary>
        <div className="pack-library"><p>專案設定決定預設，開關由你決定，只影響這台電腦上的「{project}」。切換後會依新規則重新整理索引。</p>
          {!readOnly && <><Button className="quiet" disabled={locked} onClick={() => packFile.current?.click()}><Upload size={16} />匯入規則包…</Button>
            <input ref={packFile} type="file" accept=".toml" hidden onChange={async event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) importPack(await file.text()); }} /></>}</div>
        <ul>{list.packs.map(p => {
        const checked = packOn(p), working = applying?.name === p.name && !applying.before;
        return <li key={p.name}><div><b>{p.label}</b><small>{p.description}</small><small>{packOrigin(p, list.packs)}</small>
          <small className="pack-source">{packSource(p)}<code title={p.path}>{p.path}</code>{!readOnly && <button type="button" className="pack-action" disabled={locked}
            onClick={() => p.source === 'user' ? removePack(p) : copyPack(p)}>{p.source === 'user' ? '移除' : '複製到你的規則包'}</button>}</small></div>
          <div className="plugin-controls"><span className="plugin-state" data-tone={checked ? 'on' : undefined}>{packStatus(p, checked, working)}</span><button type="button" role="switch" aria-label={`${p.label}：本專案開關`} aria-checked={checked} aria-busy={working || undefined} disabled={locked || p.required_by.length > 0} onClick={() => requestPack(p)}><span>{checked && <Check size={14} strokeWidth={2.5} />}</span></button></div></li>;
      })}</ul></details>
    </SlidingSelection><PluginDetail plugin={current} missing={missing} bundled={list.bundled.find(p => p.id === missing)} locked={locked} install={beginInstall} installBundle={install} remove={() => current && open({ kind: 'remove', plugin: current })} rollback={() => current && rollback(current)} enable={() => current && requestToggle(current)}
      chooseProgram={program => current && chooseProgram(current, program)} clearProgram={program => { if (current) void setProgram(current, program, null); }} /></div>
    {dialog && <Dialog open title={dialog.kind === 'install' ? '安裝外掛' : dialog.kind === 'enable' ? `啟用「${dialog.plugin.name}」？` : dialog.kind === 'program' ? `指定 ${dialog.program.name} 的位置` : `移除「${dialog.plugin.name}」？`} onClose={close}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); if (dialog.kind === 'install') { if (path.trim()) install(path.trim()); } else if (dialog.kind === 'enable') void toggle(dialog.plugin, true); else if (dialog.kind === 'program') { if (path.trim()) void setProgram(dialog.plugin, dialog.program, path.trim()); } else remove(dialog.plugin); }}>
        {dialog.kind === 'install' ? <><p><FolderOpen size={20} />安裝只會複製檔案，不會執行或啟用外掛。</p>
          {list.bundled.length > 0 && <section aria-label="內附外掛"><h3>內附外掛</h3>{list.bundled.map(item => <BundledChoice key={item.id} item={item} locked={locked} install={install} />)}</section>}
          <label>作者提供的外掛資料夾{pathPicker ? <><Button onClick={() => void browse('plugin')} disabled={locked}>選擇資料夾…</Button><span className="plugin-path">{path || '尚未選擇資料夾'}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder="輸入完整資料夾路徑" autoComplete="off" spellCheck={false} required />}</label></>
          : dialog.kind === 'program' ? <><p><SquareTerminal size={20} />選擇這台電腦上的 {dialog.program.name} 執行檔，它必須在專案資料夾之外。所有專案的「{dialog.plugin.name}」都會改用它。</p><label>程式位置{pathPicker ? <><Button onClick={() => void browse('program')} disabled={locked}>選擇程式…</Button><span className="plugin-path">{path || '尚未選擇程式'}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder={`例如 /usr/local/bin/${dialog.program.name}`} autoComplete="off" spellCheck={false} required />}</label></>
          : dialog.kind === 'enable' ? <><p><ShieldCheck size={20} />僅在「{project}」啟用。請先確認這個外掛的用途。</p><div className="plugin-consent"><strong>{dialog.plugin.description}</strong><small>作者：{dialog.plugin.author ?? '未提供'}（未驗證）</small><Permissions plugin={dialog.plugin} /></div></> : <p><Boxes size={20} />這台電腦上的所有專案都將無法再使用它。原資料夾與個人設定會保留。</p>}
        {error && <p role="alert" className="plugin-warning">{error}</p>}<footer><Button onClick={close} disabled={busy}>取消</Button><Button type="submit" className="primary" disabled={locked || (dialog.kind === 'install' || dialog.kind === 'program') && !path.trim()}>{busy ? '正在處理…' : dialog.kind === 'enable' ? '在本專案啟用' : dialog.kind === 'install' ? '安裝' : dialog.kind === 'program' ? '改用這個程式' : '移除外掛'}</Button></footer>
      </form></Dialog>}
    {replacing && <Dialog open title="取代你的規則包？" onClose={() => { if (!busy) setReplacing(null); }}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); importPack(replacing.content, true); }}>
        <p><Layers size={20} />{replacing.message}取代後，這台電腦上用到它的專案都會改用新內容；之後可以復原。</p>
        <footer><Button onClick={() => setReplacing(null)} disabled={busy}>取消</Button><Button type="submit" className="primary" disabled={locked}>{busy ? '正在處理…' : '取代'}</Button></footer>
      </form></Dialog>}
    <UndoBar notice={notice} canJudge={false} canUndo={!locked && !!notice?.revert && !dialog && !replacing} undoing={busy} onDismiss={() => setNotice(null)} onUndo={() => { if (notice?.revert) revert(notice.revert); }} />
  </div>;
}
