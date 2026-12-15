import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronRight, FilePenLine, Folder, Link2, Search, Unlink, X } from 'lucide-react';
import type { BrokenRef, FormatMismatch, HygieneRepairInput } from '@contract';
import { errorMessage, useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { t } from '../../i18n';
import { href } from '../../routes';
import { driftKinds } from '../../shared/driftFindings';
import { number } from '../../shared/format';
import { relinkable } from './model';
import type { LinkCause } from './model';
import { RadarFileVisual } from './RadarMedia';
import { useRadarRepairs } from './RadarRepairs';
import './repairs.css';

function filename(path: string) { return path.slice(path.lastIndexOf('/') + 1); }
function parent(path: string) { return path.slice(0, Math.max(0, path.lastIndexOf('/'))); }
const occurrence = ({ from: path, line, col, raw }: BrokenRef) => ({ path, line, col, raw });

export function Relink({ link, expanded, toggle }: { link: BrokenRef; expanded: boolean; toggle: () => void }) {
  const { writable, enabled, busy, cause, repair } = useRadarRepairs();
  const trigger = useRef<HTMLButtonElement>(null);
  if (!writable || !relinkable(link)) return null;
  const found = cause(link);
  const target = found?.kind === 'renamed' && found.new_path ? found.new_path : null;
  const pickerLabel = expanded ? t.common.cancel : target ? t.hygiene.text.chooseAnotherTarget : t.hygiene.text.relink;
  return <>
    <div className="radar-relink-actions">
      {target && <button type="button" className="button primary radar-relink-direct" data-direct-relink={target} disabled={busy || !enabled}
        title={`${t.hygiene.text.relinkTo} ${target}`} aria-label={`${t.hygiene.text.relinkTo} ${target} · ${link.raw}:${link.line}`}
        onClick={async () => { if (await repair({ kind: 'broken', ...occurrence(link), new_path: target }) && expanded) toggle(); }}>
        <Link2 size={16} aria-hidden="true" /><span>{t.hygiene.text.relinkTo}</span><code dir="rtl"><bdi dir="ltr">{target}</bdi></code>
      </button>}
      <button type="button" ref={trigger} className="button quiet radar-relink" disabled={busy || (!expanded && !enabled)} aria-expanded={expanded}
        aria-label={`${pickerLabel} · ${link.raw}:${link.line}`} onClick={toggle}>
        {expanded ? <X size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
        {pickerLabel}
      </button>
    </div>
    {expanded && <TargetPicker link={link} close={() => { toggle(); trigger.current?.focus(); }} />}
  </>;
}

function TargetPicker({ link, close }: { link: BrokenRef; close: () => void }) {
  const { repair, enabled, busy, cause } = useRadarRepairs();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const renamed = cause(link);
  const initial = renamed?.kind === 'renamed' ? renamed.new_path : filename((link.target ?? link.raw.split(/[?#]/)[0]).replace(/\/+$/, ''));
  const [term, setTerm] = useState(() => initial.length <= 128 ? initial : '');
  const [folder, setFolder] = useState('');
  const q = term.trim();
  const search = useRead('search', q ? [{ kind: 'files', q, limit: 25 }] : null);
  const tree = useRead('tree', q ? null : [folder, false]);
  const result = q ? search : tree;
  const rows = q ? search.resource.state === 'ready' ? search.resource.data.files.filter(item => !item.hidden).map(item => ({ path: item.path, directory: false })) : []
    : tree.resource.state === 'ready' ? tree.resource.data.children.map(node => ({ path: node.path, directory: node.type === 'dir' })) : [];
  const { from: path, line, col, raw } = link;
  return <div className="radar-target-picker" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); close(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)'));
      const next = options[options.indexOf(event.target as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); event.stopPropagation(); next.focus(); }
    }
  }}>
    <div className="radar-target-search">
      <Search size={16} aria-hidden="true" />
      <input ref={field} type="search" aria-label={t.hygiene.text.linkTarget} placeholder={t.common.search} value={term} maxLength={128}
        onChange={event => setTerm(event.currentTarget.value)} />
      <button type="button" className="icon-button" aria-label={t.hygiene.text.projectRoot} title={t.hygiene.text.projectRoot}
        onClick={() => { setTerm(''); setFolder(''); field.current?.focus(); }}><Folder size={16} aria-hidden="true" /></button>
    </div>
    {!q && folder && <Button className="quiet" onClick={() => setFolder(parent(folder))}><ArrowUp size={16} aria-hidden="true" /><code>{folder}</code></Button>}
    {result.resource.state === 'error' ? <div role="alert">{errorMessage(result.resource.error)} <Button onClick={result.retry}>{t.common.retry}</Button></div>
      : result.resource.state === 'loading' ? <span role="status">{t.common.loading}</span>
        : !rows.length ? <span role="status">{t.hygiene.text.noTarget}</span> : <div className="radar-target-options">
          {rows.map(({ path: target, directory }) => <div key={target} className="radar-target-row">
            <button type="button" className="select-row" disabled={busy || !enabled || result.fetching}
              aria-label={`${t.hygiene.text.relink} · ${target}`} data-relink-to={target}
              onClick={async () => { if (await repair({ kind: 'broken', path, line, col, raw, new_path: target })) close(); }}>
              <RadarFileVisual path={target} directory={directory} />
              <span><strong>{filename(target)}</strong>{q && parent(target) && <code>{parent(target)}/</code>}</span>
              <Link2 size={16} aria-hidden="true" />
            </button>
            {directory && <button type="button" className="icon-button" aria-label={t.hygiene.dynamic.open(target)} onClick={() => setFolder(target)}>
              <ChevronRight size={16} aria-hidden="true" />
            </button>}
          </div>)}
        </div>}
  </div>;
}

const unlinkable = (link: BrokenRef, cause: LinkCause | undefined) => relinkable(link) && link.kind === 'md_link' && cause?.kind === 'gone' && !!cause.commit;

export function LinkCauseNote({ link, cause }: { link: BrokenRef; cause: LinkCause }) {
  const { writable, enabled, busy, repair } = useRadarRepairs();
  if (cause.kind === 'gone' && !cause.commit) return null;
  return <p className="radar-link-cause">
    <span>{driftKinds[cause.kind]}</span>
    {cause.kind === 'renamed' && <code>→ {cause.new_path}</code>}
    {cause.commit && <a href={href('git', { sha: cause.commit.sha })}><code>{cause.commit.short}</code> {cause.commit.subject}</a>}
    {writable && unlinkable(link, cause) && <button type="button" className="button quiet radar-unlink" data-unlink={link.raw} disabled={busy || !enabled}
      aria-label={`${t.hygiene.text.unlink} · ${link.raw}:${link.line}`} onClick={() => void repair({ kind: 'unlink', ...occurrence(link) })}>
      <Unlink size={16} aria-hidden="true" />{t.hygiene.text.unlink}
    </button>}
  </p>;
}

export function BrokenBulkActions({ refs }: { refs: readonly BrokenRef[] }) {
  const { writable, enabled, busy, cause, repairAll } = useRadarRepairs();
  if (!writable) return null;
  const moved: HygieneRepairInput[] = [], gone: HygieneRepairInput[] = [];
  for (const ref of refs.filter(relinkable)) {
    const found = cause(ref);
    if (found?.kind === 'renamed') moved.push({ kind: 'broken', ...occurrence(ref), new_path: found.new_path });
    else if (unlinkable(ref, found)) gone.push({ kind: 'unlink', ...occurrence(ref) });
  }
  return <>
    {moved.length > 0 && <Button className="primary" data-relink-moved disabled={busy || !enabled} onClick={() => void repairAll(moved)}>
      <Link2 size={16} aria-hidden="true" />{t.hygiene.text.relinkMoved}<b>{number.format(moved.length)}</b>
    </Button>}
    {gone.length > 0 && <Button data-unlink-gone disabled={busy || !enabled} onClick={() => void repairAll(gone)}>
      <Unlink size={16} aria-hidden="true" />{t.hygiene.text.unlinkGone}<b>{number.format(gone.length)}</b>
    </Button>}
  </>;
}

export function FixAllExtensions({ items }: { items: readonly FormatMismatch[] }) {
  const { writable, enabled, busy, repairAll } = useRadarRepairs();
  const fixable = items.filter(item => !item.noise);
  if (!writable || !fixable.length) return null;
  return <Button className="primary" data-fix-all-extensions disabled={busy || !enabled}
    onClick={() => void repairAll(fixable.map(({ path, detected }) => ({ kind: 'format', path, detected })))}>
    <FilePenLine size={16} aria-hidden="true" />{t.hygiene.text.fixAll}<b>{number.format(fixable.length)}</b>
  </Button>;
}

export function FixExtension({ item }: { item: FormatMismatch }) {
  const { writable, enabled, busy, repair } = useRadarRepairs();
  const visible = writable && !item.noise;
  const { path, detected } = item;
  const refs = useRead('refs', visible ? [path] : null);
  if (!visible) return null;
  const next = path.slice(0, path.lastIndexOf('.') + 1) + detected;
  const inbound = refs.resource.state === 'ready' ? refs.resource.data.inbound.filter(hit => hit.match === 'exact') : [];
  return <div className="radar-extension-fix">
    <Button className="primary" disabled={busy || !enabled || refs.fetching || refs.resource.state !== 'ready'}
      data-fix-extension={path} onClick={() => void repair({ kind: 'format', path, detected })}>
      <FilePenLine size={16} aria-hidden="true" />{t.hygiene.text.fixExtension}<code>{filename(next)}</code>
    </Button>
    {refs.resource.state === 'error' && <div role="alert">{errorMessage(refs.resource.error)} <Button onClick={refs.retry}>{t.common.retry}</Button></div>}
    {!!inbound.length && <details><summary>{t.hygiene.dynamic.updateLinks(inbound.length)}</summary>
      <div>{inbound.map((ref, i) => <a key={i} href={href('tree', { path: ref.from, line: ref.line })}>{ref.from}:{ref.line}</a>)}</div>
    </details>}
  </div>;
}
