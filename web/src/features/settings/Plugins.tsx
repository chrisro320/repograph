import { number, t } from '../../i18n';
import { useRef, useState } from 'react';
import { Bot, Boxes, Check, ChevronRight, Copy, Layers, Plus, Scale, ShieldCheck, SquareTerminal, Trash2, Upload } from 'lucide-react';
import type { PluginDetail as Detail, PackInstalled, PackState, PluginList, PluginProgram } from '@contract';
import { api, RequestError, UserFacingError } from '../../api';
import { errorMessage, useMeta } from '../../api/hooks';
import { Button, Dialog, Tag } from '../../design/ui';
import { AccessNote } from '../../shared/AccessNote';
import type { ManageNotice } from '../../shared/manageNotice';
import { UndoBar } from '../../shared/UndoBar';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { BundledChoice, Permissions, PluginDetail } from './PluginDetail';
import { isJudge, packOrigin, packSource, packStatus, pluginStatus } from './pluginPresentation';
import { pathPicker } from '../../shared/pathPicker';

type DialogState = { kind: 'install' } | { kind: 'enable' | 'remove'; plugin: Detail } | { kind: 'program'; plugin: Detail; program: PluginProgram };
type Library = { name: string; content: string | null };
type PackChange = { pack: PackState; choice: boolean | null };
type Revert = { kind: 'enabled'; plugin: Detail; enabled: boolean } | { kind: 'program'; plugin: Detail; name: string; path: string | null } | { kind: 'packs'; changes: PackChange[]; target: PackState } | ({ kind: 'library' } & Library);
type Notice = ManageNotice & { revert?: Revert };

function ProjectSwitch({ name, plugin, checked, readOnly, busy, working, onToggle }: {
  name: string; plugin?: string; checked: boolean; readOnly: boolean; busy: boolean; working?: boolean; onToggle: () => void;
}) {
  return <button className="plugin-switch" type="button" role="switch" data-plugin-toggle={plugin}
    aria-label={t.settings.projectToggle(name)} aria-checked={checked} aria-busy={working || undefined}
    disabled={readOnly} aria-disabled={busy || undefined} onClick={onToggle}>
    <span>{checked && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}</span>
  </button>;
}

export function Plugins({ view, list, readOnly, project, reload }: {
  view: 'plugins' | 'packs'; list: PluginList; readOnly: boolean; project: string; reload: () => void;
}) {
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
      setNotice({ message: t.settings.pluginStateNotice(p.name, enabled, restoring), undoable: !restoring, revert: restoring ? undefined : { kind: 'enabled', plugin: result, enabled: !enabled } });
    }, !restoring && enabled, !restoring && !enabled ? `plugin:${p.id}` : undefined);
  }
  async function setProgram(p: Detail, program: PluginProgram, next: string | null, restoring = false) {
    await write(async () => {
      const result = next === null ? await api.clearPluginProgram(p.id, program.name) : await api.setPluginProgram(p.id, program.name, { path: next });
      const now = result.programs.find(item => item.name === program.name);
      setNotice({ message: t.settings.programChangeNotice(p.name, program.name, now?.path ?? next, next !== null, restoring), undoable: !restoring,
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
      if (!restoring && !desired && now.enabled) throw new UserFacingError(t.settings.packStillUsed(target.label));
      setApplying({ name: target.name, enabled: now.enabled, before: list });
      const message = restoring ? t.settings.packRestored(target.label)
        : changes.length > 1 ? t.settings.packsDisabledTogether(target.label)
        : t.settings.packStateChanged(target.label, now.enabled);
      setNotice({ message, undoable: !restoring, revert: restoring ? undefined : { kind: 'packs', changes: applied.reverse(), target } });
    } catch (e) {
      let rollbackError = '';
      for (const { pack, choice } of applied.reverse()) {
        try { await api.choosePack(pack.name, { choice }); }
        catch (failure) { rollbackError ||= failure instanceof RequestError ? failure.message : errorMessage(failure); }
      }
      setApplying(null);
      const message = e instanceof RequestError ? e.message : errorMessage(e);
      setControlError({ key: `pack:${target.name}`, message: rollbackError ? t.settings.rollbackFailed(message, rollbackError) : message });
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
      if (active.has(pack.name)) throw new UserFacingError(t.settings.rulePackDependenciesFormACycle);
      if (visited.has(pack.name)) return;
      active.add(pack.name);
      for (const name of pack.required_by) {
        const dependent = list.packs.find(item => item.name === name);
        if (!dependent) throw new UserFacingError(t.settings.dependentNotFound(name));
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
  const installed = (item: PackInstalled, verb: string) => ({ restore: { name: item.name, content: item.previous }, message: t.settings.installedPackNotice(verb, item.label, item.path) });
  function importPack(content: string, replace = false) {
    void library(async () => installed((await api.installPack({ content, replace })).item, replace ? t.settings.replacedYourRulePack : t.settings.addedToYourRulePacks), false, replace ? undefined : content);
  }
  function removePack(p: PackState) {
    void library(async () => ({ restore: { name: p.name, content: (await api.removePack(p.name)).item.content }, message: t.settings.packRemovedFromLibrary(p.label) }));
  }
  function copyPack(p: PackState) {
    void library(async () => installed((await api.copyPack(p.name)).item, t.settings.copiedToYourRulePacks));
  }
  function restoreLibrary({ name, content }: Library) {
    void library(async () => {
      if (content === null) await api.removePack(name);
      else await api.installPack({ content, replace: true });
      return { restore: { name, content: null }, message: t.settings.libraryPackRestored(name) };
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
    setNotice({ message: result.enabled ? t.settings.pluginUpdated(result.name) : t.settings.pluginInstalledNotEnabled(result.name), undoable: false });
  }, dialog?.kind === 'install', controlKey); }
  function remove(p: Detail) { void write(async () => {
    await api.removePlugin(p.id); focus(); setNotice({ message: t.settings.pluginRemoved(p.name), undoable: false });
  }, true); }
  function rollback(p: Detail) { void write(async () => {
    const restored = await api.rollbackPlugin(p.id, { revision: p.revision });
    setNotice({ message: t.settings.pluginRolledBack(p.name, restored.version, restored.enabled), undoable: false });
  }); }
  function group(title: string, rows: Detail[] | string[]) {
    if (!rows.length) return null;
    return <section className="plugin-group" aria-label={title}><h3>{title} <span>{number.format(rows.length)}</span></h3><ul>{rows.map(row => {
      const p = typeof row === 'string' ? undefined : row, id = typeof row === 'string' ? row : row.id;
      const name = p?.name ?? id, active = id === (current?.id ?? missing);
      const Icon = p && isJudge(p) ? Scale : p?.extensions.some(e => e.point === 'assistant') ? Bot : Boxes;
      const status = p ? pluginStatus(p) : t.settings.notInstalled;
      const bundled = list.bundled.find(item => item.id === id);
      const issue = controlError?.key === `plugin:${id}` ? controlError.message : null;
      return <li key={id} className="plugin-row" data-flip={id} data-selected={active || undefined}>
        <button className="plugin-row-main" type="button" data-row-primary onClick={() => select(id)} aria-pressed={active} aria-label={t.settings.viewPluginDetails(name)}>
          <span className="plugin-glyph" data-assistant={Icon === Bot || undefined}><Icon size={20} aria-hidden="true" /></span>
          <b>{name}</b>{p?.description && <span className="plugin-description">{p.description}</span>}
        </button>
        <div className="plugin-controls">
          {status && <span className="plugin-state" data-tone={p?.enabled && p.last_result?.ok === false ? 'warn' : undefined}>{status}</span>}
          {p ? <ProjectSwitch name={name} plugin={id} checked={p.enabled} readOnly={readOnly} busy={busy} onToggle={() => requestToggle(p)} />
            : <Button className="quiet" disabled={locked} aria-label={t.settings.installNamed(name)} onClick={() => { select(id); if (bundled) install(bundled.path, `plugin:${id}`); else beginInstall(); }}>{t.settings.install}</Button>}
        </div>
        {issue && <small className="plugin-control-error" role="alert">{issue}</small>}
      </li>;
    })}</ul></section>;
  }
  const packs = view === 'packs';
  const enabled = packs ? list.packs.filter(packOn).length : on.length;
  const total = packs ? list.packs.length : list.installed.length;
  const Icon = packs ? Layers : Boxes;
  const title = packs ? t.settings.rulePacks : t.settings.projectExtensions2;
  return <div className="plugin-workspace" ref={root}>
    <AccessNote meta={meta && readOnly && !meta.read_only ? { ...meta, read_only: true } : meta} className="plugin-warning" />
    {list.warning && <p className="plugin-warning" role="status">{list.warning} <Button className="quiet" onClick={reload}>{t.settings.reload}</Button></p>}
    <header className="plugin-heading">
      <h2><Icon size={20} aria-hidden="true" />{title}<span><span className="visually-hidden">{t.settings.enabledInThisProject} </span>{number.format(enabled)} / {number.format(total)}</span></h2>
      {packs ? <Button disabled={locked} onClick={() => packFile.current?.click()}><Upload size={16} />{t.settings.importRulePack}</Button>
        : <Button disabled={locked} data-plugin-install onClick={beginInstall}><Plus size={16} />{t.settings.installExtension}</Button>}
    </header>
    {packs ? <section className="plugin-packs" aria-label={title}>
      <input ref={packFile} type="file" accept=".toml" hidden disabled={locked} onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        try { importPack(await file.text()); }
        catch { setNotice({ message: t.settings.packReadFailed(file.name), tone: 'error', undoable: false }); }
      }} />
      <ul>{list.packs.map(p => {
        const checked = packOn(p), working = applying?.name === p.name && !applying.before;
        const parents = t.settings.quotedList(p.required_by.map(name => list.packs.find(item => item.name === name)?.label ?? name));
        const issue = controlError?.key === `pack:${p.name}` ? controlError.message : null;
        const status = packStatus(p, checked, working);
        const personal = p.source === 'user', action = personal ? t.common.remove : t.settings.copyToYourRulePacks;
        const ActionIcon = personal ? Trash2 : Copy;
        return <li className="pack-row" key={p.name}>
          <details>
            <summary><ChevronRight size={16} aria-hidden="true" /><b>{p.label}</b>
              {status && <Tag className="tag-accent">{status}</Tag>}
            </summary>
            <div className="pack-info">
              {p.description && <p>{p.description}</p>}
              {!parents && (p.choice !== null || p.project_default) && <p>{packOrigin(p, list.packs)}</p>}
              <div className="pack-source"><span>{packSource(p)}</span><code>{p.path}</code></div>
            </div>
          </details>
          <div className="plugin-controls">
            <button type="button" className="icon-button pack-action" disabled={locked} title={action} aria-label={`${action} · ${p.label}`}
              onClick={() => personal ? removePack(p) : copyPack(p)}><ActionIcon size={16} aria-hidden="true" /></button>
            <ProjectSwitch name={p.label} checked={checked} readOnly={readOnly} busy={busy} working={working} onToggle={() => requestPack(p)} />
          </div>
          {parents && <div className="pack-dependencies"><span>{t.settings.usedBy(parents)}</span>
            {checked && <button type="button" className="inline-link" disabled={locked} onClick={() => requestPack(p)}>{t.settings.disableTogether}</button>}
          </div>}
          {issue && <small className="plugin-control-error" role="alert">{issue}</small>}
        </li>;
      })}</ul>
    </section> : (current || missing) && <>
      <SlidingSelection look="ring" className="plugin-inventory" options=".plugin-row" reflow=".plugin-row">
        {group(t.settings.enabledInThisProject, on)}
        {group(t.settings.installedButNotEnabled, off)}
        {group(t.settings.recommendedForThisProjectButNot, list.recommended_missing)}
      </SlidingSelection>
      <PluginDetail plugin={current} missing={missing} bundled={list.bundled.find(p => p.id === missing)} locked={locked} install={beginInstall} installBundle={install} remove={() => current && open({ kind: 'remove', plugin: current })} rollback={() => current && rollback(current)} enable={() => current && requestToggle(current)}
        chooseProgram={program => current && chooseProgram(current, program)} clearProgram={program => { if (current) void setProgram(current, program, null); }} />
    </>}
    {dialog && <Dialog open title={dialog.kind === 'install' ? t.settings.installExtension2 : dialog.kind === 'enable' ? t.settings.enablePluginQuestion(dialog.plugin.name) : dialog.kind === 'program' ? t.settings.programLocationTitle(dialog.program.name) : t.settings.removePluginQuestion(dialog.plugin.name)} onClose={close}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); if (dialog.kind === 'install') { if (path.trim()) install(path.trim()); else setError(t.settings.selectAnExtensionFolder); } else if (dialog.kind === 'enable') void toggle(dialog.plugin, true); else if (dialog.kind === 'program') { if (path.trim()) void setProgram(dialog.plugin, dialog.program, path.trim()); else setError(t.settings.selectAProgramLocation); } else remove(dialog.plugin); }}>
        {dialog.kind === 'install' ? <>{list.bundled.length > 0 && <section aria-label={t.settings.bundledExtensions}><h3>{t.settings.bundledExtensions}</h3>{list.bundled.map(item => <BundledChoice key={item.id} item={item} locked={locked} install={install} />)}</section>}
          <label>{t.settings.extensionFolder}{pathPicker ? <><Button onClick={() => void browse('plugin')} disabled={locked}>{t.settings.selectFolder}</Button><span className="plugin-path">{path || t.settings.noFolderSelected}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder={t.settings.enterTheFullFolderPath} autoComplete="off" spellCheck={false} />}</label></>
          : dialog.kind === 'program' ? <><p><SquareTerminal size={20} />{t.settings.programLocationDescription(dialog.program.name)}</p><label>{t.settings.programLocation}{pathPicker ? <><Button onClick={() => void browse('program')} disabled={locked}>{t.settings.selectProgram}</Button><span className="plugin-path">{path || t.settings.noProgramSelected}</span></> : <input value={path} onChange={e => setPath(e.target.value)} placeholder={t.settings.exampleProgramPath(dialog.program.name)} autoComplete="off" spellCheck={false} />}</label></>
          : dialog.kind === 'enable' ? <><p><ShieldCheck size={20} />{t.settings.onlyEnableForProject(project)}</p><div className="plugin-consent"><strong>{dialog.plugin.description}</strong><small>{t.settings.unverifiedAuthor(dialog.plugin.author ?? t.common.notProvided)}</small><Permissions plugin={dialog.plugin} /></div></> : <p><Boxes size={20} />{t.settings.noProjectsWillBeAbleTo}</p>}
        {error && <p role="alert" className="plugin-warning">{error}</p>}<footer><Button onClick={close} disabled={busy}>{t.common.cancel}</Button><Button type="submit" className="primary" disabled={locked}>{busy ? t.settings.processing : dialog.kind === 'enable' ? t.settings.enableInThisProject : dialog.kind === 'install' ? t.settings.install : dialog.kind === 'program' ? t.settings.useThisProgram : t.settings.removeExtension}</Button></footer>
      </form></Dialog>}
    {replacing && <Dialog open title={t.settings.replaceYourRulePack} onClose={() => { if (!busy) setReplacing(null); }}>
      <form className="plugin-form" onSubmit={event => { event.preventDefault(); importPack(replacing.content, true); }}>
        <p><Layers size={20} />{replacing.message}{t.settings.projectsOnThisComputerThatUse}</p>
        <footer><Button onClick={() => setReplacing(null)} disabled={busy}>{t.common.cancel}</Button><Button type="submit" className="primary" disabled={locked}>{busy ? t.settings.processing : t.settings.replace}</Button></footer>
      </form></Dialog>}
    <UndoBar notice={notice} canJudge={false} canUndo={!locked && !!notice?.revert && !dialog && !replacing} undoing={busy} onDismiss={() => setNotice(null)} onUndo={() => { if (notice?.revert) revert(notice.revert); }} />
  </div>;
}
