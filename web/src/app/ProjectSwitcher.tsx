import { useCallback, useEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { ArrowUp, ChevronRight, CircleAlert, ExternalLink, Folder, FolderPlus, LoaderCircle, Lock, LockOpen, X } from 'lucide-react';
import type { FolderListing, Meta, ProjectEntry, ProjectList } from '@contract';
import { mockControls } from '../api';
import { errorMessage } from '../api/hooks';
import { Dialog } from '../design/ui';
import { t } from '../i18n';
import { ScanIndicator, WatchDetails } from './Scan';
import { projectHost } from '../shared/projectHost';
import type { ProjectHost } from '../shared/projectHost';
import { shortcutLabel } from '../shared/shortcuts';

interface Busy { key: string; abort: AbortController }

function Failed({ error }: { error: unknown }) {
  return <p className="project-failure" role="alert"><CircleAlert size={16} aria-hidden="true" />
    <span><strong>{t.app.switcher.failed}</strong><small>{errorMessage(error)}</small></span></p>;
}

export function ProjectSwitcher({ meta, repo, rescan, rescanning, rescanError, refresh }: {
  meta: Meta | null; repo: string; rescan: () => void; rescanning: boolean; rescanError: unknown; refresh: () => void;
}) {
  const host = projectHost(!!meta?.switchable);
  const popover = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<ProjectList | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [failure, setFailure] = useState<{ key: string; reason: unknown } | null>(null);
  const [locking, setLocking] = useState(false);
  const [removed, setRemoved] = useState<ProjectEntry | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!host) return;
    let controller = new AbortController();
    const load = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      host.list(signal).then(next => {
        if (signal.aborted) return;
        setList(next);
        setListError(null);
      }, reason => { if (!signal.aborted) setListError(reason); });
    };
    load();
    const element = popover.current;
    const toggled = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return;
      setRemoved(null);
      load();
    };
    element?.addEventListener('toggle', toggled);
    return () => {
      controller.abort();
      element?.removeEventListener('toggle', toggled);
    };
  }, [host]);

  async function run(key: string, work: (signal: AbortSignal) => Promise<void>) {
    const abort = new AbortController();
    setBusy({ key, abort });
    setFailure(null);
    setRemoved(null);
    try {
      await work(abort.signal);
    } catch (reason) {
      if (!abort.signal.aborted) setFailure({ key, reason });
    } finally {
      setBusy(current => current?.abort === abort ? null : current);
    }
  }
  async function remove(entry: ProjectEntry) {
    if (!host) return;
    try {
      setList(await host.remove(entry.id));
      setRemoved(entry);
      setFailure(null);
    } catch (reason) { setFailure({ key: entry.id, reason }); }
  }
  async function restore(entry: ProjectEntry) {
    if (!host) return;
    try {
      setList(await host.restore(entry.id));
      setRemoved(null);
    } catch (reason) { setFailure({ key: entry.id, reason }); }
  }

  const readOnly = !!meta?.read_only;
  const mock = mockControls;
  const toggleLock = host ? () => {
    setLocking(true); setFailure(null);
    void host.setReadOnly(!readOnly).catch(reason => setFailure({ key: 'lock', reason })).finally(() => setLocking(false));
  } : mock ? () => { mock.toggleReadOnly(); refresh(); } : null;
  const ModeIcon = locking ? LoaderCircle : meta?.catalog_writable ? LockOpen : Lock;
  const access = readOnly ? t.app.switcher.readOnly : meta?.catalog_writable ? t.app.switcher.writable : t.app.switcher.notWritable;
  const others = list ? list.recent.filter(entry => entry.id !== list.current_id) : [];
  return <>
    <div className="header-popover project-info" id="project-info" popover="auto" ref={popover}>
      <span className="menu-label">{t.app.switcher.current}</span>
      <strong>{repo}</strong>{meta && <p className="project-location">{meta.repo_root}</p>}
      {meta && host?.openInBrowser && <button type="button" className="button quiet project-browser" disabled={!!busy} onClick={() => void run('browser', () => host.openInBrowser!())}>
        <ExternalLink size={14} aria-hidden="true" />{t.app.switcher.browser}</button>}
      <div className="project-facts"><ScanIndicator meta={meta} />
        {meta && (toggleLock ? <button type="button" className="access-tag" onClick={toggleLock} disabled={!!busy || locking} aria-pressed={readOnly}
          title={readOnly ? t.app.switcher.unlock : t.app.switcher.lock}>
          <ModeIcon size={14} className={locking ? 'spinning' : undefined} aria-hidden="true" />{access}</button>
          : <span className="access-tag"><ModeIcon size={14} aria-hidden="true" />{access}</span>)}</div>
      {meta && <WatchDetails meta={meta} rescan={rescan} rescanning={rescanning} error={rescanError} />}
      {host && <section className="project-switch" aria-label={t.app.switcher.switch}>
        <span className="menu-label">{t.app.switcher.switch}</span>
        {list ? others.length ? <ul className="project-list">{others.map(entry => <ProjectRow key={entry.id} entry={entry} busy={busy}
          failure={failure?.key === entry.id ? failure.reason : null}
          open={() => void run(entry.id, signal => host.open(entry.id, signal))} remove={() => void remove(entry)}
          cancel={host.desktop ? null : () => busy?.abort.abort()} />)}</ul>
          : <p className="project-note">{t.app.switcher.noOthers}</p>
          : listError != null ? <p className="project-note" role="alert">{t.app.switcher.listError(errorMessage(listError))}</p>
          : <p className="project-note">{t.app.switcher.loading}</p>}
        {removed && <p className="project-note" role="status">{t.app.switcher.removed(removed.name)}
          <button type="button" className="inline-link" onClick={() => void restore(removed)}>{t.common.undo}</button></p>}
        {failure && !others.some(entry => entry.id === failure.key) && <Failed error={failure.reason} />}
        <div className="project-actions">
          {host.openFolder && <button type="button" className="button" disabled={!!busy} onClick={() => setAdding(true)}>
            <FolderPlus size={16} aria-hidden="true" />{t.app.switcher.addFolder}</button>}
          {host.pickFolder && <button type="button" className="button" disabled={!!busy} onClick={() => void run('folder', () => host.pickFolder!())}>
            {busy?.key === 'folder' ? <LoaderCircle size={16} className="spinning" aria-hidden="true" /> : <FolderPlus size={16} aria-hidden="true" />}{t.app.switcher.addFolder}</button>}
          {host.openLauncher && <button type="button" className="button quiet" disabled={!!busy} onClick={() => void run('launcher', () => host.openLauncher!())}>{t.app.switcher.launcher}<kbd>{shortcutLabel('Shift+O')}</kbd></button>}
        </div>
      </section>}
      {meta && <small className="project-version">Repograph {meta.version}</small>}
    </div>
    {adding && host && <AddProject host={host} onClose={() => setAdding(false)} />}
  </>;
}

function ProjectRow({ entry, busy, failure, open, remove, cancel }: {
  entry: ProjectEntry; busy: Busy | null; failure: unknown; open: () => void; remove: () => void; cancel: (() => void) | null;
}) {
  const opening = busy?.key === entry.id;
  return <li data-opening={opening || undefined}>
    <button type="button" className="project-row" disabled={!!busy} onClick={open} title={entry.root}>
      <span className="project-row-name"><span>{entry.name}</span>
        {opening ? <LoaderCircle size={14} className="spinning" aria-hidden="true" /> : entry.read_only && <Lock size={14} aria-label={t.app.switcher.readOnly} />}</span>
      <small data-issue={entry.issue ? '' : undefined}>{entry.issue ?? (opening ? t.app.switcher.opening : entry.root)}</small>
      {opening && entry.issue && <small>{t.app.switcher.opening}</small>}
      {failure != null && <small data-issue="" role="alert">{errorMessage(failure)}</small>}
    </button>
    <div className="project-row-action">{opening && cancel && <button type="button" className="button quiet" onClick={cancel}>{t.common.cancel}</button>}
      <button type="button" className="icon-button" disabled={!!busy} onClick={remove}
        aria-label={t.app.switcher.removeNamed(entry.name)} title={t.app.switcher.remove}><X size={14} aria-hidden="true" /></button></div>
  </li>;
}

function AddProject({ host, onClose }: { host: ProjectHost; onClose: () => void }) {
  const [path, setPath] = useState('');
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [browseError, setBrowseError] = useState<unknown>(null);
  const [opening, setOpening] = useState<AbortController | null>(null);
  const [error, setError] = useState<unknown>(null);
  const browsing = useRef<AbortController | null>(null);
  const browse = useCallback((target: string | null) => {
    if (!host.browse) return;
    browsing.current?.abort();
    const controller = new AbortController();
    browsing.current = controller;
    host.browse(target, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setListing(next);
      setPath(next.path);
      setBrowseError(null);
    }, reason => { if (!controller.signal.aborted) setBrowseError(reason); });
  }, [host]);
  useEffect(() => {
    browse(null);
    return () => browsing.current?.abort();
  }, [browse]);
  async function openFolder(root: string) {
    if (!root || opening || !host.openFolder) return;
    browsing.current?.abort();
    const controller = new AbortController();
    setPath(root);
    setOpening(controller);
    setError(null);
    try {
      await host.openFolder(root, controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason);
    } finally {
      setOpening(current => current === controller ? null : current);
    }
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void openFolder(path === listing?.path ? path : path.trim());
  }
  function close() {
    opening?.abort();
    onClose();
  }
  return <Dialog title={t.app.switcher.addTitle} open onClose={close}>
    <form className="add-project" onSubmit={submit} noValidate>
      <div className="add-project-path">
        <label htmlFor="project-folder-path">{t.app.switcher.folderPath}</label>
        <span><input id="project-folder-path" value={path} onChange={event => setPath(event.target.value)} placeholder={t.app.switcher.pathPlaceholder}
          spellCheck={false} autoComplete="off" disabled={!!opening} />
          <button type="submit" className="button" disabled={!path.trim() || !!opening}>
            {opening ? <><LoaderCircle size={16} className="spinning" aria-hidden="true" />{t.app.switcher.opening}</> : t.app.switcher.openFolder}</button></span>
      </div>
      <div className="folder-browser" role="group" aria-label={t.app.switcher.chooseFolder}>
        <button type="button" className="folder-row" disabled={!listing?.parent || !!opening} onClick={() => browse(listing?.parent ?? null)}>
          <ArrowUp size={16} aria-hidden="true" />{t.app.switcher.parent}</button>
        {listing?.dirs.map(dir => <div key={dir.path} className="folder-entry">
          <button type="button" className="folder-row folder-open" disabled={!!opening} onClick={() => void openFolder(dir.path)}>
            <Folder size={16} aria-hidden="true" /><span>{dir.name}</span></button>
          <button type="button" className="folder-browse" disabled={!!opening} onClick={() => browse(dir.path)}
            aria-label={t.app.switcher.browseNamed(dir.name)} title={t.app.switcher.browseNamed(dir.name)}>
            <ChevronRight size={16} aria-hidden="true" /></button>
        </div>)}
        {listing && !listing.dirs.length && <p className="project-note">{t.app.switcher.noFolders}</p>}
        {listing?.truncated && <p className="project-note">{t.app.switcher.truncated}</p>}
        {browseError != null && <p className="project-note" role="alert">{errorMessage(browseError)}</p>}
      </div>
      {error != null && <Failed error={error} />}
      <div className="add-project-actions">
        <button type="button" className="button" onClick={close}>{opening ? t.app.switcher.stopOpening : t.common.cancel}</button>
      </div>
    </form>
  </Dialog>;
}
