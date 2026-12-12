import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, AudioLines, Box, Ellipsis, FileImage, FileText, FolderTree, Folders, GripVertical } from 'lucide-react';
import type { DocSummary, UnitDetail, UnitType } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useHeld, useMeta, useRead } from '../../api/hooks';
import { ArrowLink, Empty, PageHeading, Skeleton, StatusDot, Tag } from '../../design/ui';
import { SourceLink } from '../../shared/SourceLink';
import { fullDate, number, shortDate, t } from '../../i18n';
import { href } from '../../routes';
import { DocumentRows, MaturityBadge } from '../../shared/DocumentRows';
import { bytes, kinds } from '../../shared/format';
import type { ManageNotice } from '../../shared/manageNotice';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { usePresenceMotion, useSwitchMotion } from '../../design/motion';
import { ContactImage } from '../../shared/previews';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { useReflow } from '../../shared/listMotion';
import './units.css';

function UnitTitle({ title }: { title: string }) {
  return title.split(/(?<=[：，、；。！？])|(?=[（(])/u).map((clause, i) => <span key={i}>{clause}</span>);
}

type Group = UnitType['groups'][number];
type Unit = Group['units'][number];
interface Drop { id: string; group: Group; revision: string }
interface UnitDrag { id: string; group: string }

function CardBody({ unit, status, movable }: { unit: Unit; status: string | null; movable?: boolean }) {
  return <>
    <div className="unit-card-top"><h3><UnitTitle title={unit.title} /></h3>
      <ArrowRight size={16} className="unit-card-arrow" aria-hidden="true" />{movable && <GripVertical size={16} className="unit-grip" aria-hidden="true" />}</div>
    {status && <StatusDot tone="warm" label={status} />}
    <div className="atlas-card-meta"><span data-empty={unit.docs === 0 ? '' : undefined}><FileText size={14} aria-hidden="true" />{t.units.docs(unit.docs)}</span>
      <span data-empty={unit.media === 0 ? '' : undefined}><FileImage size={14} aria-hidden="true" />{t.units.assets(unit.media)}</span>
      <time dateTime={unit.mtime} title={fullDate.format(new Date(unit.mtime))}>{t.units.updated(shortDate.format(new Date(unit.mtime)))}</time></div>
  </>;
}

function jumpToSection(section: HTMLElement | null | undefined) {
  section?.scrollIntoView({ block: 'start', inline: 'nearest' });
  section?.focus({ preventScroll: true });
}

function MoveUnit({ unit, destinations, busy, onMove }: { unit: Unit; destinations: Group[]; busy: boolean; onMove: (group: Group) => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const style = { '--unit-move-anchor': `--unit-${id.replace(/[^a-z0-9-]/gi, '')}` } as CSSProperties;
  return <div className="unit-move" style={style}>
    <button type="button" popoverTarget={id} className="icon-button unit-move-trigger" disabled={busy} aria-label={t.units.moveNamed(unit.title)} title={t.units.moveToGroup}>
      <Ellipsis size={16} aria-hidden="true" />
    </button>
    <div className="unit-move-menu" id={id} ref={menu} popover="auto" role="group" aria-label={t.units.moveToGroup}>
      {destinations.map(group => <button type="button" className="select-row" key={group.id} onClick={() => { menu.current?.hidePopover(); onMove(group); }}>
        {group.label}<ArrowRight size={14} aria-hidden="true" />
      </button>)}
    </div>
  </div>;
}

export function Directory({ type, move, busy = false }: { type: UnitType; move?: { revision: string; drop: (input: Drop) => void }; busy?: boolean }) {
  const { drag, start, ghost } = usePointerDrag<UnitDrag>();
  const board = useRef<HTMLDivElement>(null);
  useReflow(board, '.unit-cards > li');
  const afterMove = useRef<{ id: string; nextId?: string; group: string } | null>(null);
  useLayoutEffect(() => {
    if (busy || !afterMove.current) return;
    const { id, nextId, group } = afterMove.current;
    afterMove.current = null;
    if (!type.groups.find(item => item.id === group)?.units.some(unit => unit.id === id) &&
      (document.activeElement === document.body || board.current?.contains(document.activeElement))) {
      const next = nextId && board.current?.querySelector<HTMLElement>(`[data-unit-id="${CSS.escape(nextId)}"] .unit-move-trigger`);
      (next || board.current?.querySelector<HTMLElement>(`[data-unit-group="${CSS.escape(group)}"] .unit-section-heading h2`))?.focus({ preventScroll: true });
    }
  }, [busy, type.groups]);
  const groups = type.groups.filter(group => group.units.length > 0 || (move && group.accepts_moves));
  const targets = move ? type.groups.filter(group => group.accepts_moves) : [];
  const dock = drag ? targets.filter(group => group.id !== drag.payload.group) : [];
  const dockExit = usePresenceMotion<HTMLDivElement>();
  usePointerDrop(board, key => {
    const group = dock.find(item => item.id === key.replace(/^dock:/, ''));
    if (drag && move && !busy && group) move.drop({ id: drag.payload.id, group, revision: move.revision });
  });
  if (!groups.length) return <Empty page icon={Folders} title={t.units.noUnits} action={<ArrowLink to={href('tree')}>{t.units.browseStructure}</ArrowLink>} />;

  return <div ref={board} className="unit-directory" data-pointer-zone="">
    <nav className="unit-jumps" aria-label={t.units.groups}>
      <div>{groups.map(group => <button type="button" key={group.id} onClick={() => {
        jumpToSection(board.current?.querySelector<HTMLElement>(`[data-unit-group="${CSS.escape(group.id)}"] h2`));
      }}>{group.label}<small data-empty={group.units.length === 0 ? '' : undefined}>{number.format(group.units.length)}</small></button>)}</div>
    </nav>
    <div className="unit-groups">
    {groups.map(group => {
      const destinations = targets.filter(target => target.id !== group.id);
      const movable = !busy && destinations.length > 0;
      return <section key={group.id} data-count={group.units.length} aria-label={group.label} data-unit-group={group.id}
        data-pointer-drop={dock.includes(group) ? group.id : undefined}>
        <header className="unit-section-heading"><h2 tabIndex={-1}>{group.label}</h2><small className="unit-section-count">{t.units.items(group.units.length)}</small>
          <span className="unit-section-drop" data-pointer-feedback>{pointerDropLabel({ action: 'move', target: group.label })}</span></header>
        {group.units.length ? <ul className="atlas-cards unit-cards">{group.units.map((unit, i) => {
          const status = unit.status_label ?? (unit.status !== group.id ? unit.status : null);
          const shownStatus = status && status !== group.label ? status : null;
          return <li key={unit.id} data-unit-id={unit.id} data-flip={unit.id}><a className="atlas-card atlas-card-body" href={href('units', { type: type.id, id: unit.id })}
            draggable={false} data-pointer-source={movable || undefined} data-dragging={drag?.payload.id === unit.id || undefined}
            onPointerDown={movable ? event => start(event, () => ({
              payload: { id: unit.id, group: group.id },
              preview: <div className="atlas-card-body unit-drag-card"><CardBody unit={unit} status={shownStatus} /></div>,
            })) : undefined}>
            <CardBody unit={unit} status={shownStatus} movable={destinations.length > 0} />
          </a>
          {move && destinations.length > 0 && <MoveUnit unit={unit} destinations={destinations} busy={busy} onMove={target => {
            if (busy) return;
            afterMove.current = { id: unit.id, nextId: (group.units[i + 1] ?? group.units[i - 1])?.id, group: group.id };
            move.drop({ id: unit.id, group: target, revision: move.revision });
          }} />}
          </li>;
        })}</ul> : <p className="unit-group-empty">{t.units.noUnitsInGroup}</p>}
      </section>;
    })}
    </div>
    <PointerDragOverlay drag={drag} ghost={ghost} className="unit-directory" />
    {dock.length > 0 && <div className="unit-drop-dock" ref={dockExit} role="group" aria-label={t.units.moveToGroup}>{dock.map(group =>
      <div key={group.id} className="unit-drop-target" data-pointer-drop={`dock:${group.id}`}>
        <ArrowDownToLine size={16} aria-hidden="true" /><span data-pointer-feedback>{pointerDropLabel({ action: 'move', target: group.label })}</span><small>{number.format(group.units.length)}</small></div>
    )}</div>}
  </div>;
}

function UnitBoard({ type }: { type: UnitType }) {
  const { meta, refresh } = useMeta();
  const revision = meta && !meta.read_only && meta.catalog_writable ? meta.catalog_revision : null;
  const writable = revision !== null && type.groups.some(group => group.accepts_moves);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  async function change(input?: Drop) {
    if (!writable || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (input) {
        await api.moveUnit({ type: type.id, id: input.id, group: input.group.id }, input.revision);
        setNotice({ message: t.units.moved(input.group.label), undoable: true });
      } else {
        await api.undo();
        refresh();
        setNotice({ message: t.units.undone, undoable: false, durationMs: 4000 });
      }
    } catch (error) {
      refresh();
      const message = error instanceof RequestError && error.status === 409 ? error.message : errorMessage(error);
      setNotice({ message, tone: 'error', undoable: false });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return <><Directory type={type} busy={busy} move={writable ? { revision, drop: change } : undefined} />
    <UndoBar notice={notice} canUndo={writable} canJudge={false} undoing={busy} onUndo={() => void change()} onDismiss={() => setNotice(null)} /></>;
}

function NewerDocument({ link }: { link: NonNullable<DocSummary['replaced_by']> }) {
  return <a className="unit-newer-doc" href={href('docs', { path: link.path })}>{t.units.newerDocument(link.title)}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

function UnitDocuments({ docs }: { docs: DocSummary[] }) {
  if (!docs.some(doc => doc.replaced_by)) return <DocumentRows docs={docs} />;
  return <>{docs.map(doc => <div key={doc.path}><DocumentRows docs={[doc]} />
    {doc.replaced_by && <NewerDocument link={doc.replaced_by} />}</div>)}</>;
}

function Members({ unit, type }: { unit: UnitDetail; type: UnitType }) {
  const members = useRef<HTMLDivElement>(null);
  const group = type.groups.find(item => item.id === unit.group);
  const status = unit.status_label ?? group?.label;
  const manifest = unit.docs.find(doc => doc.path === unit.manifest);
  const manifestView = manifest ? 'docs' : 'tree';
  const docs = unit.docs.filter(doc => doc.path !== unit.manifest);
  const other = unit.other.filter(file => file.path !== unit.manifest);
  const sections = [
    { key: 'linked', label: t.units.linkedDocs, count: unit.linked_docs?.length ?? 0 },
    { key: 'docs', label: t.units.otherDocs, count: docs.length },
    { key: 'media', label: t.units.media, count: unit.media.length },
    { key: 'other', label: t.units.otherFiles, count: other.length },
  ].filter(item => item.count > 0);
  return <>
    <div className="unit-facts">{status && <Tag className="tag-square unit-status">{status}</Tag>}
      {group && group.label !== status && <span>{group.label}</span>}
      <span>{t.units.files(unit.files)} · {bytes(unit.bytes)}</span><time dateTime={unit.mtime}>{t.units.updated(fullDate.format(new Date(unit.mtime)))}</time></div>
    <div className="unit-member-actions">
      <a className="unit-manifest" href={href(manifestView, { path: unit.manifest })}><FileText size={20} aria-hidden="true" /><span><strong>{manifest ? t.units.readManifest : t.units.openManifest}</strong><small>{unit.manifest.split('/').at(-1)}</small></span>{manifest && <MaturityBadge value={manifest.maturity} />}<ArrowUpRight size={16} aria-hidden="true" /></a>
      {manifest?.replaced_by && <NewerDocument link={manifest.replaced_by} />}
      <a className="button quiet" href={href('tree', { path: unit.id })}><FolderTree size={16} aria-hidden="true" />{t.units.viewFolder}</a>
    </div>
    {sections.length > 0 && <nav className="unit-jumps unit-member-jumps" aria-label={t.units.browseContents}><div>{sections.map(section =>
      <button type="button" key={section.key} onClick={() => jumpToSection(members.current?.querySelector<HTMLElement>(`[data-unit-section="${section.key}"] h2`))}>
        {section.label}<small>{number.format(section.count)}</small>
      </button>)}</div></nav>}
    <div className="unit-members" ref={members}>
      {!!unit.linked_docs?.length && <section aria-label={t.units.linkedDocs} data-unit-section="linked"><header className="unit-section-heading"><h2 tabIndex={-1}>{t.units.linkedDocs}</h2><small>{t.units.documentCount(unit.linked_docs.length)}</small></header>
        <UnitDocuments docs={unit.linked_docs} /></section>}
      {docs.length > 0 && <section aria-label={t.units.otherDocs} data-unit-section="docs"><header className="unit-section-heading"><h2 tabIndex={-1}>{t.units.otherDocs}</h2><small>{t.units.documentCount(docs.length)}</small></header>
        <UnitDocuments docs={docs} /></section>}
      {unit.media.length > 0 && <section aria-label={t.units.unitAssets} data-unit-section="media"><header className="unit-section-heading"><h2 tabIndex={-1}>{t.units.media}</h2><small>{t.units.assetCount(unit.media.length)}</small></header>
        <ul className="unit-media">{unit.media.map(asset => <li key={asset.path}><a href={href('assets', { path: asset.path })} title={asset.path}>
          <div className="unit-thumbnail">{asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} />
            : asset.kind === 'model' ? <ModelThumbnail path={asset.path} mtime={asset.mtime} size={asset.size} fallback={<Box size={32} aria-hidden="true" />} />
              : <AudioLines size={32} aria-hidden="true" />}</div>
          <strong>{asset.name}</strong><small>{kinds[asset.kind]} · {bytes(asset.size)}</small></a></li>)}</ul></section>}
      {other.length > 0 && <section aria-label={t.units.unitOtherFiles} data-unit-section="other"><header className="unit-section-heading"><h2 tabIndex={-1}>{t.units.otherFiles}</h2><small>{t.units.fileCount(other.length)}</small></header>
        <ul className="unit-files">{other.map(file => <li key={file.path}><a className="select-row" href={href('tree', { path: file.path })} title={file.path}>
          <span>{file.path.startsWith(`${unit.id}/`) ? file.path.slice(unit.id.length + 1) : file.path}</span><small>{bytes(file.size)}</small><ArrowRight size={14} aria-hidden="true" /></a></li>)}</ul></section>}
      {!sections.length && <p className="muted">{t.units.noOtherFiles}</p>}
    </div>
  </>;
}

export default function Units({ params }: { params: URLSearchParams }) {
  const typeId = params.get('type');
  const id = params.get('id');
  const group = params.get('group');
  const list = useRead('units', []);
  const detail = useRead('unit', typeId && id ? [typeId, id] : null);
  const types = list.resource.state === 'ready' ? list.resource.data.types : null;
  const held = useHeld<UnitDetail | null>(typeId && id ? detail.resource : { state: 'ready', data: null });
  const requestedType = types?.find(item => item.id === typeId);
  const unit = id && requestedType && held.state === 'ready' ? held.data : null;
  const type = unit ? types?.find(item => item.id === unit.type) : requestedType;
  const boardPosition = useRef<{ type: string; id: string; group: string | null; top: number } | null>(null);
  const page = useRef<HTMLElement>(null);
  const members = useRef<HTMLDivElement>(null);
  const shownUnit = unit ? `${unit.type}:${unit.id}` : held.state === 'error' ? id : null;
  useSwitchMotion(members, shownUnit);
  const shownType = type?.id;
  const detailOpen = !!id;
  useLayoutEffect(() => {
    if (!shownType || (detailOpen && !shownUnit)) return;
    const saved = boardPosition.current;
    const returning = !detailOpen && saved?.type === shownType && saved.group === group;
    if (!detailOpen && group && !returning) {
      const heading = page.current?.querySelector<HTMLElement>(`[data-unit-group="${CSS.escape(group)}"] h2`);
      if (heading) { jumpToSection(heading); return; }
    }
    window.scrollTo(0, returning ? saved.top : 0);
    if (returning) {
      page.current?.querySelector<HTMLElement>(`[data-unit-id="${CSS.escape(saved.id)}"] > a`)?.focus({ preventScroll: true });
    }
  }, [detailOpen, shownType, shownUnit, group]);
  return <section className="work-main units-page" ref={page} onClickCapture={event => {
    if (!type || id || !(event.target instanceof Element) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const item = event.target.closest('.unit-cards li > a')?.closest<HTMLElement>('[data-unit-id]');
    if (item?.dataset.unitId) boardPosition.current = { type: type.id, id: item.dataset.unitId, group, top: window.scrollY };
  }}>
    <PageHeading name={unit ? `${t.units.files(unit.files)} · ${bytes(unit.bytes)}`
      : type ? id ? type.label : t.units.items(type.groups.reduce((count, group) => count + group.units.length, 0))
      : types ? t.units.types(types.length) : t.units.directory} title={unit ? <UnitTitle title={unit.title} /> : id && type ? id : type?.label ?? t.units.title}
      tools={id && type ? <SourceLink parent={{ href: href('units', { type: type.id }), label: t.units.typeDirectory(type.label) }} /> : <SourceLink />} />
    {list.resource.state === 'error' ? <Failure error={list.resource.error} retry={list.retry} /> : !types ? <Skeleton variant="cards" count={6} label={t.units.loadingDirectory} />
      : !type ? <Empty title={typeId ? t.units.missingType : types.length ? t.units.chooseType : t.units.noTypes}>
        {types.length > 0 ? <nav className="unit-types" aria-label={t.units.unitTypes}>{types.map(item => <a key={item.id} href={href('units', { type: item.id })}>{item.label}<ArrowRight size={14} aria-hidden="true" /></a>)}</nav>
          : <ArrowLink to={href('tree')}>{t.units.browseStructure}</ArrowLink>}
      </Empty>
      : !id ? <UnitBoard key={type.id} type={type} /> : held.state === 'error' ? <Failure error={held.error} retry={detail.retry} />
      : unit ? <div ref={members}><Members key={shownUnit} unit={unit} type={type} /></div> : <Skeleton variant="rows" count={6} label={t.units.loadingFiles} />}
  </section>;
}
