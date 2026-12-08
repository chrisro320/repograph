import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUp, CircleAlert, Folder, FolderPlus, LoaderCircle, Lock, LockOpen, X } from 'lucide-react';
import type { FolderListing, Meta, ProjectEntry, ProjectList } from '@contract';
import { mockControls } from '../api';
import { errorMessage } from '../api/hooks';
import { Dialog } from '../design/ui';
import { ScanIndicator, WatchDetails } from './Scan';
import { projectHost } from './projectHost';
import type { ProjectHost } from './projectHost';

interface Busy { key: string; abort: AbortController }

function Failed({ error }: { error: unknown }) {
  return <p className="project-failure" role="alert"><CircleAlert size={16} aria-hidden="true" />
    <span><strong>沒有切換，目前的專案保持開啟。</strong><small>{errorMessage(error)}</small></span></p>;
}

export function ProjectSwitcher({ meta, repo, rescan, rescanning, rescanError, refresh }: {
  meta: Meta | null; repo: string; rescan: () => void; rescanning: boolean; rescanError: unknown; refresh: () => void;
}) {
  const host = projectHost(!!meta?.switchable);
  const popover = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<ProjectList | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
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
      if (!abort.signal.aborted) setFailure(reason);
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
    } catch (reason) { setFailure(reason); }
  }
  async function restore(entry: ProjectEntry) {
    if (!host) return;
    try {
      setList(await host.restore(entry.id));
      setRemoved(null);
    } catch (reason) { setFailure(reason); }
  }

  const readOnly = !!meta?.read_only;
  const mock = mockControls;
  const toggleLock = host ? () => void run('lock', signal => host.setReadOnly(!readOnly, signal))
    : mock ? () => { mock.toggleReadOnly(); refresh(); } : null;
  const ModeIcon = busy?.key === 'lock' ? LoaderCircle : meta?.catalog_writable ? LockOpen : Lock;
  const access = readOnly ? '唯讀' : meta?.catalog_writable ? '可寫入' : '無法寫入';
  const others = list ? list.recent.filter(entry => entry.id !== list.current_id) : [];
  return <>
    <div className="header-popover project-info" id="project-info" popover="auto" ref={popover}>
      <span className="menu-label">目前開啟的專案</span>
      <strong>{repo}</strong>{meta && <p className="project-location">{meta.repo_root}</p>}
      <div className="project-facts"><ScanIndicator meta={meta} />
        {meta && (toggleLock ? <button type="button" className="access-tag" onClick={toggleLock} disabled={!!busy} aria-pressed={readOnly}
          title={readOnly ? '解除唯讀，允許整理與寫入' : '改成唯讀，暫停所有寫入'}>
          <ModeIcon size={14} className={busy?.key === 'lock' ? 'spinning' : undefined} aria-hidden="true" />{access}</button>
          : <span className="access-tag"><ModeIcon size={14} aria-hidden="true" />{access}</span>)}</div>
      {meta && <WatchDetails meta={meta} rescan={rescan} rescanning={rescanning} error={rescanError} />}
      {host && <section className="project-switch" aria-label="切換專案">
        <span className="menu-label">切換專案</span>
        {list ? others.length ? <ul className="project-list">{others.map(entry => <ProjectRow key={entry.id} entry={entry} busy={busy}
          open={() => void run(entry.id, signal => host.open(entry.id, signal))} remove={() => void remove(entry)}
          cancel={host.desktop ? null : () => busy?.abort.abort()} />)}</ul>
          : <p className="project-note">清單裡還沒有其他專案，可以用下方按鈕加入。</p>
          : listError != null ? <p className="project-note" role="alert">讀不到本機專案清單：{errorMessage(listError)}</p>
          : <p className="project-note">正在讀取本機專案清單…</p>}
        {removed && <p className="project-note" role="status">已從清單移除「{removed.name}」，資料夾本身沒有變動。
          <button type="button" className="project-link" onClick={() => void restore(removed)}>復原</button></p>}
        {failure != null && <Failed error={failure} />}
        <div className="project-actions">
          {host.openFolder && <button type="button" className="button" disabled={!!busy} onClick={() => setAdding(true)}>
            <FolderPlus size={16} aria-hidden="true" />加入本機專案資料夾…</button>}
          {host.pickFolder && <button type="button" className="button" disabled={!!busy} onClick={() => void run('folder', () => host.pickFolder!())}>
            {busy?.key === 'folder' ? <LoaderCircle size={16} className="spinning" aria-hidden="true" /> : <FolderPlus size={16} aria-hidden="true" />}加入本機專案資料夾…</button>}
          {host.openLauncher && <button type="button" className="button quiet" onClick={() => void host.openLauncher!()}>完整啟動器<kbd>Ctrl+Shift+O</kbd></button>}
        </div>
      </section>}
      {meta && <small className="project-version">Repograph {meta.version}</small>}
    </div>
    {adding && host && <AddProject host={host} onClose={() => setAdding(false)} />}
  </>;
}

function ProjectRow({ entry, busy, open, remove, cancel }: {
  entry: ProjectEntry; busy: Busy | null; open: () => void; remove: () => void; cancel: (() => void) | null;
}) {
  const opening = busy?.key === entry.id;
  return <li data-opening={opening || undefined}>
    <button type="button" className="project-row" disabled={!!busy || !!entry.issue} onClick={open} title={entry.root}>
      <span className="project-row-name"><span>{entry.name}</span>
        {opening ? <LoaderCircle size={14} className="spinning" aria-hidden="true" /> : entry.read_only && <Lock size={14} aria-label="唯讀" />}</span>
      <small data-issue={entry.issue ? '' : undefined}>{opening ? '正在開啟，較大的專案需要多一點時間…' : entry.issue ?? entry.root}</small>
    </button>
    {opening ? cancel && <button type="button" className="button quiet project-row-action" onClick={cancel}>取消</button>
      : <button type="button" className="icon-button project-row-action" disabled={!!busy} onClick={remove}
        aria-label={`從清單移除「${entry.name}」`} title="從清單移除，不會刪除資料夾"><X size={14} aria-hidden="true" /></button>}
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
  async function submit(event: FormEvent) {
    event.preventDefault();
    const root = path.trim();
    if (!root || opening || !host.openFolder) return;
    const controller = new AbortController();
    setOpening(controller);
    setError(null);
    try {
      await host.openFolder(root, controller.signal);
      onClose();
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason);
    } finally {
      setOpening(current => current === controller ? null : current);
    }
  }
  function close() {
    opening?.abort();
    onClose();
  }
  return <Dialog title="加入本機專案資料夾" open onClose={close}>
    <form className="add-project" onSubmit={event => void submit(event)} noValidate>
      <label className="add-project-path">資料夾路徑
        <span><input value={path} onChange={event => setPath(event.target.value)} placeholder="/home/你的帳號/專案"
          spellCheck={false} autoComplete="off" disabled={!!opening} />
          <button type="button" className="button" onClick={() => browse(path.trim() || null)} disabled={!!opening}>前往</button></span>
      </label>
      <div className="folder-browser" role="group" aria-label="選擇資料夾">
        <button type="button" className="folder-row" disabled={!listing?.parent || !!opening} onClick={() => browse(listing?.parent ?? null)}>
          <ArrowUp size={16} aria-hidden="true" />上一層</button>
        {listing?.dirs.map(dir => <button type="button" key={dir.path} className="folder-row" disabled={!!opening} onClick={() => browse(dir.path)}>
          <Folder size={16} aria-hidden="true" />{dir.name}</button>)}
        {listing && !listing.dirs.length && <p className="project-note">這個資料夾裡沒有子資料夾。</p>}
        {listing?.truncated && <p className="project-note">只列出前 500 個資料夾，其餘請直接輸入路徑。</p>}
        {browseError != null && <p className="project-note" role="alert">{errorMessage(browseError)}</p>}
      </div>
      <p className="project-note">第一次加入的資料夾，分類與審閱紀錄會存放在你的使用者資料夾，不會寫進這個專案。</p>
      {error != null && <Failed error={error} />}
      <div className="add-project-actions">
        <button type="button" className="button" onClick={close}>{opening ? '停止開啟' : '取消'}</button>
        <button type="submit" className="button primary" disabled={!path.trim() || !!opening}>
          {opening ? <><LoaderCircle size={16} className="spinning" aria-hidden="true" />正在開啟…</> : '開啟這個資料夾'}</button>
      </div>
    </form>
  </Dialog>;
}
