import { useRef, useState } from 'react';
import { Boxes, Check, ChevronDown, FolderOpen, Layers, Plus, ShieldCheck } from 'lucide-react';
import type { PluginDetail as Detail, PluginList } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Dialog } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Permissions, PluginDetail } from './PluginDetail';
import { pluginStatus } from './pluginPresentation';

declare global { interface Window { repographPickPluginFolder?: () => Promise<string | null> } }
type DialogState = { kind: 'install' } | { kind: 'enable' | 'remove'; plugin: Detail };
type Revert = { plugin: Detail; enabled: boolean };
type Notice = ManageNotice & { revert?: Revert };

export function Plugins({ list, readOnly, project, reload }: { list: PluginList; readOnly: boolean; project: string; reload: () => void }) {
  const [selected, select] = useState(''), [dialog, show] = useState<DialogState | null>(null);
  const [path, setPath] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const pending = useRef(false), root = useRef<HTMLDivElement>(null);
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
      setNotice({ message: restoring ? `已復原：「${p.name}」在本專案已${state}。` : `已在本專案${state}「${p.name}」。`, undoable: !restoring, revert: restoring ? undefined : { plugin: result, enabled: !enabled } });
    }, !restoring && enabled);
  }
  function requestToggle(p: Detail) { if (!locked) { select(p.id); if (p.enabled) void toggle(p, false); else open({ kind: 'enable', plugin: p }); } }
  const beginInstall = () => open({ kind: 'install' });
  const nativePick = window.repographPickPluginFolder;
  async function browse() {
    try { const picked = await nativePick?.(); if (picked) setPath(picked); }
    catch (e) { setError(errorMessage(e)); }
  }
  function install() { void write(async () => {
    const result = await api.installPlugin({ path: path.trim() }); select(result.id); focus(result.id);
    setNotice({ message: result.enabled ? `已更新「${result.name}」，本專案繼續使用。` : `已安裝「${result.name}」，尚未在本專案啟用。`, undoable: false });
  }, true); }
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
      <details className="plugin-packs"><summary><Layers size={16} /><b>內建規則包</b><span>已啟用 {list.packs.filter(p => p.enabled).length} / {list.packs.length}</span><ChevronDown size={16} /></summary><p>由專案設定決定，不需要安裝。</p><ul>{list.packs.map(p => <li key={p.name}><div><b>{p.label}</b><small>{p.description}</small></div><span>{p.enabled ? '已啟用' : '未啟用'}</span></li>)}</ul></details>
    </SlidingSelection><PluginDetail plugin={current} missing={missing} locked={locked} install={beginInstall} remove={() => current && open({ kind: 'remove', plugin: current })} rollback={() => current && rollback(current)} enable={() => current && requestToggle(current)} /></div>
    {dialog && <Dialog open title={dialog.kind === 'install' ? '安裝外掛' : dialog.kind === 'enable' ? `啟用「${dialog.plugin.name}」？` : `移除「${dialog.plugin.name}」？`} onClose={close}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); if (dialog.kind === 'install') { if (path.trim()) install(); } else if (dialog.kind === 'enable') void toggle(dialog.plugin, true); else remove(dialog.plugin); }}>
        {dialog.kind === 'install' ? <><p><FolderOpen size={20} />選擇作者提供的外掛資料夾。安裝只會複製檔案，不會執行或啟用外掛。</p><label>外掛資料夾{nativePick ? <><Button onClick={() => void browse()} disabled={locked}>選擇資料夾…</Button><span className="plugin-path">{path || '尚未選擇資料夾'}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder="輸入完整資料夾路徑" autoComplete="off" spellCheck={false} required />}</label></> : dialog.kind === 'enable' ? <><p><ShieldCheck size={20} />僅在「{project}」啟用。請先確認這個外掛的用途。</p><div className="plugin-consent"><strong>{dialog.plugin.description}</strong><small>作者：{dialog.plugin.author ?? '未提供'}（未驗證）</small><Permissions plugin={dialog.plugin} /></div></> : <p><Boxes size={20} />這台電腦上的所有專案都將無法再使用它。原資料夾與個人設定會保留。</p>}
        {error && <p role="alert" className="plugin-warning">{error}</p>}<footer><Button onClick={close} disabled={busy}>取消</Button><Button type="submit" className="primary" disabled={locked || dialog.kind === 'install' && !path.trim()}>{busy ? '正在處理…' : dialog.kind === 'enable' ? '在本專案啟用' : dialog.kind === 'install' ? '安裝' : '移除外掛'}</Button></footer>
      </form></Dialog>}
    <UndoBar notice={notice} canJudge={false} canUndo={!locked && !!notice?.revert && !dialog} undoing={busy} onDismiss={() => setNotice(null)} onUndo={() => { if (notice?.revert) void toggle(notice.revert.plugin, notice.revert.enabled, true); }} />
  </div>;
}
