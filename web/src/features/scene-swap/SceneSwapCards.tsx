import { useDeferredValue, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { File, FileImage, Plus, Search, X } from 'lucide-react';
import type { PreviewCandidate } from '@contract';
import { thumbUrl } from '../../api';
import { useRead } from '../../api/hooks';
import type { PreviewStillSource } from '../../api/hooks';
import { fileName, previewError } from './sceneSwapState';
import { useFrameCanvas } from './SceneSwapStage';

export function SwapModal({ className, children, title, actions, onClose }: {
  className: string; children: ReactNode; title: string; actions?: ReactNode; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const scroll = { left: window.scrollX, top: window.scrollY, behavior: 'instant' } as const;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
      if (window.scrollX !== scroll.left || window.scrollY !== scroll.top) window.scrollTo(scroll);
    };
  }, []);
  return createPortal(<dialog ref={ref} className={className} aria-labelledby={heading} onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <header className="scene-swap-heading">
      <h2 id={heading} title={title}>{title}</h2>
      {actions}
      <button type="button" className="icon-button" aria-label="關閉" onClick={onClose}><X size={20} aria-hidden="true" /></button>
    </header>
    {children}
  </dialog>, document.body);
}

export function SwapThumb({ path, image, version, stills, trial = null }: {
  path: string; image: boolean; version: string; stills: PreviewStillSource; trial?: number | null;
}) {
  const src = image ? thumbUrl(path, 160, version) : undefined;
  const [ready, setReady] = useState<string>();
  const { canvas, latest } = useFrameCanvas(trial, false, stills);
  const hasStill = trial !== null && latest;
  const Icon = image ? FileImage : File;
  return <span className="scene-swap-thumb">
    {!ready && !hasStill && <Icon size={22} aria-hidden="true" />}
    {src ? <>
      {ready && ready !== src && <img src={ready} alt="" data-ready="true" decoding="sync" />}
      <img key={src} src={src} alt="" data-ready={ready === src} loading="lazy" decoding="async" onLoad={() => setReady(src)} />
    </> : <canvas ref={canvas} hidden={!hasStill} aria-hidden="true" />}
  </span>;
}

export function CandidateCard({ path, image, version, stills, entry, selected, busy, disabled, choose, showPath }: {
  path: string; image: boolean; version: string; stills: PreviewStillSource; entry?: PreviewCandidate; selected?: boolean; busy?: boolean;
  disabled?: boolean; choose: (path: string) => void; showPath?: boolean;
}) {
  const name = fileName(path);
  const failed = entry?.state === 'failed' && !busy;
  return <li><button type="button" className="scene-swap-card" title={path} disabled={disabled} data-file={path}
    aria-pressed={showPath ? undefined : !!selected} aria-busy={busy || undefined} data-failed={failed || undefined} onClick={() => choose(path)}>
    <SwapThumb path={path} image={image} version={version} stills={stills} trial={image ? null : entry?.still_trial} />
    <span className="scene-swap-card-label">{entry && <b>{entry.key}</b>}<span>{name}</span></span>
    {failed && <small className="scene-swap-card-failure">遊戲讀不了這個檔</small>}
    {showPath && <small className="scene-swap-card-path">{path}</small>}
  </button></li>;
}

export function CandidateGrid({ files, candidates, image, version, stills, selected, loading, pending, disabled, choose, add }: {
  files: string[]; candidates: ReadonlyMap<string, PreviewCandidate>; image: boolean; version: string; stills: PreviewStillSource; selected?: string;
  loading?: string; pending?: string; disabled: boolean; choose: (path: string) => void; add: () => void;
}) {
  return <ul className="scene-swap-grid" aria-label="點一下，換上去看看">
    {files.map(file => {
      const entry = candidates.get(file);
      return <CandidateCard key={file} path={file} entry={entry} image={image} version={version} stills={stills} choose={choose} disabled={disabled}
        selected={!!entry && entry.key === selected} busy={pending === file || !!entry && entry.key === loading} />;
    })}
    <li><button type="button" className="scene-swap-add" disabled={disabled} onClick={add}>
      <Plus size={20} aria-hidden="true" />加別的檔案
    </button></li>
  </ul>;
}

export function CandidatePicker({ path, image, version, stills, choose, onClose }: {
  path: string; image: boolean; version: string; stills: PreviewStillSource; choose: (path: string) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const { resource } = useRead('previewCandidates', [path, deferred.trim()]);
  return <SwapModal className="dialog scene-swap-picker" title="加別的檔案" onClose={onClose}>
    <label className="scene-swap-search"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="搜尋檔案" placeholder="搜尋檔案" autoFocus value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="scene-swap-picker-results">
      {resource.state === 'ready' && (resource.data.files.length ? <ul className="scene-swap-grid" aria-label="搜尋結果">
        {resource.data.files.map(file => <CandidateCard key={file} path={file} image={image} version={version} stills={stills} choose={choose} showPath />)}
      </ul> : <p>找不到符合的檔案。</p>)}
      {resource.state === 'error' && <p role="alert">{previewError(resource.error)}</p>}
    </div>
  </SwapModal>;
}
