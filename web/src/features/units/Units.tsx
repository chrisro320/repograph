import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, AudioLines, Box, FileText, GripVertical } from 'lucide-react';
import type { UnitDetail, UnitType } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { Empty, Loading, PageHeading, StatusDot, Tag } from '../../design/ui';
import { href } from '../../routes';
import { DocumentRows } from '../../shared/DocumentRows';
import { bytes, fullDate, kinds, number, shortDate } from '../../shared/format';
import type { ManageNotice } from '../../shared/manageNotice';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { reducedMotion, spring } from '../../shared/motion';
import { ContactImage } from '../../shared/previews';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import './units.css';

function UnitTitle({ title }: { title: string }) {
  return title.split(/(?<=[：，、；。！？])|(?=[（(])/u).map((clause, i) => <span key={i}>{clause}</span>);
}

type Group = UnitType['groups'][number];
type Unit = Group['units'][number];
interface Drop { id: string; group: Group; revision: string }
interface Dragging { unit: Unit; status: string | null; group: string; revision: string; x: number; y: number; rect: DOMRect }
const unitMime = 'application/x-repograph-unit';
const transparentPixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const dragScale = 0.6;
const pointerGap = 16;

function CardBody({ unit, status, draggable }: { unit: Unit; status: string | null; draggable: boolean }) {
  return <>
    <div className="unit-card-top"><h3><UnitTitle title={unit.title} /></h3>
      <ArrowRight size={15} className="unit-card-arrow" aria-hidden="true" />{draggable && <GripVertical size={15} className="unit-grip" aria-hidden="true" />}</div>
    {status && <StatusDot tone="warm" label={status} />}
    <div className="atlas-card-meta"><span>文件 {number.format(unit.docs)} · 媒體 {number.format(unit.media)}</span>
      <time dateTime={unit.mtime} title={fullDate.format(new Date(unit.mtime))}>更新 {shortDate.format(new Date(unit.mtime))}</time></div>
  </>;
}

export function Directory({ type, move, busy = false }: { type: UnitType; move?: { revision: string; drop: (input: Drop) => void }; busy?: boolean }) {
  const [drag, setDrag] = useState<Dragging | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const blank = useRef<HTMLImageElement | null>(null);
  const chip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const image = new Image();
    image.src = transparentPixel;
    blank.current = image;
  }, []);
  useEffect(() => {
    if (!drag) return;
    const follow = (event: globalThis.DragEvent) => {
      if (event.clientX || event.clientY) chip.current?.style.setProperty('translate', `${event.clientX + pointerGap}px ${event.clientY + pointerGap}px`);
    };
    document.addEventListener('dragover', follow);
    return () => document.removeEventListener('dragover', follow);
  }, [drag]);
  useLayoutEffect(() => {
    const element = chip.current;
    if (!drag || !element || reducedMotion()) return;
    const dx = (drag.rect.left - drag.x - pointerGap) / dragScale, dy = (drag.rect.top - drag.y - pointerGap) / dragScale;
    const { easing, duration } = spring('snappy');
    element.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${1 / dragScale})` }, { transform: 'none' }], { duration, easing });
  }, [drag]);
  function endDrag() { setDrag(null); setOver(null); }
  function dropTarget(group: Group, key: string) {
    const accepts = !!(move && !busy && drag && group.accepts_moves && drag.group !== group.id);
    return { accepts, active: accepts && over === key, events: {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!accepts) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (over !== key) setOver(key);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(previous => previous === key ? null : previous);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!accepts || !drag || !move || event.dataTransfer.getData(unitMime) !== drag.unit.id) return;
        event.preventDefault();
        endDrag();
        move.drop({ id: drag.unit.id, group, revision: drag.revision });
      },
    } };
  }
  const groups = type.groups.filter(group => group.units.length > 0);
  if (!groups.length) return <Empty title="尚無單元">專案索引目前沒有符合此單元類型的資料夾。</Empty>;
  const targets = type.groups.filter(group => group.accepts_moves);
  const dock = drag && move && !busy ? targets.filter(group => group.id !== drag.group) : [];
  return <div className="unit-directory">{groups.map(group => {
    const draggable = !!move && !busy && targets.some(target => target.id !== group.id);
    const { active, events } = dropTarget(group, group.id);
    return <section key={group.id} data-count={group.units.length} aria-label={group.label}
      data-drop={active ? 'over' : undefined} {...events}>
    <header className="unit-section-heading"><h2>{group.label}</h2><small>{active ? '放開移到這裡' : `${number.format(group.units.length)} 項`}</small></header>
    <ul className="atlas-cards unit-cards">{group.units.map(unit => {
      const status = unit.status_label ?? (unit.status !== group.id ? unit.status : null);
      const shownStatus = status && status !== group.label ? status : null;
      return <li key={unit.id}><a className="atlas-card atlas-card-body" href={href('units', { type: type.id, id: unit.id })}
        draggable={draggable} data-dragging={drag?.unit.id === unit.id || undefined}
        onDragStart={event => {
          if (!draggable || !move) { event.preventDefault(); return; }
          event.dataTransfer.clearData();
          event.dataTransfer.setData(unitMime, unit.id);
          event.dataTransfer.effectAllowed = 'move';
          if (blank.current?.complete) event.dataTransfer.setDragImage(blank.current, 0, 0);
          setDrag({ unit, status: shownStatus, group: group.id, revision: move.revision, x: event.clientX, y: event.clientY, rect: event.currentTarget.getBoundingClientRect() });
        }} onDragEnd={endDrag}>
        <CardBody unit={unit} status={shownStatus} draggable={draggable} />
      </a></li>;
    })}</ul>
  </section>;
  })}
  {drag && dock.length > 0 && <>
    <div className="atlas-card atlas-card-body unit-drag-card" ref={chip} aria-hidden="true" style={{ inlineSize: drag.rect.width, blockSize: drag.rect.height,
      scale: dragScale, translate: `${drag.x + pointerGap}px ${drag.y + pointerGap}px` }}>
      <CardBody unit={drag.unit} status={drag.status} draggable={false} /></div>
    <div className="unit-drop-dock" role="group" aria-label="移到分組">{dock.map(group => {
      const { active, events } = dropTarget(group, `dock:${group.id}`);
      return <div key={group.id} className="unit-drop-target" data-drop={active ? 'over' : 'ready'} {...events}>
        <ArrowDownToLine size={15} aria-hidden="true" />{group.label}<small>{number.format(group.units.length)}</small></div>;
    })}</div>
  </>}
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
        setNotice(null);
        await api.moveUnit({ type: type.id, id: input.id, group: input.group.id }, input.revision);
        setNotice({ message: `已移到「${input.group.label}」`, undoable: true });
      } else {
        await api.undo();
        refresh();
        setNotice({ message: '已復原上一步', undoable: false, durationMs: 4000 });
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

function Members({ unit, type }: { unit: UnitDetail; type: UnitType }) {
  const group = type.groups.find(item => item.id === unit.group);
  const status = unit.status_label ?? unit.status ?? '未設定狀態';
  const manifestView = unit.docs.some(doc => doc.path === unit.manifest) ? 'docs' : 'tree';
  return <>
    <div className="unit-facts"><Tag className="tag-square unit-status">{status}</Tag>
      {group && group.label !== status && <span>分組：{group.label}</span>}
      <span>{number.format(unit.files)} 個檔案 · {bytes(unit.bytes)}</span><time dateTime={unit.mtime}>更新 {fullDate.format(new Date(unit.mtime))}</time></div>
    <a className="unit-manifest" href={href(manifestView, { path: unit.manifest })}><FileText size={18} aria-hidden="true" /><span><strong>開啟單元主檔</strong><code>{unit.manifest}</code></span><ArrowUpRight size={16} aria-hidden="true" /></a>
    <div className="unit-members">
      {unit.docs.length > 0 && <section aria-label="單元文件"><header className="unit-section-heading"><h2>文件</h2><small>{number.format(unit.docs.length)} 份</small></header>
        <DocumentRows docs={unit.docs} /></section>}
      {unit.media.length > 0 && <section aria-label="單元媒體"><header className="unit-section-heading"><h2>媒體</h2><small>{number.format(unit.media.length)} 件</small></header>
        <ul className="unit-media">{unit.media.map(asset => <li key={asset.path}><a href={href('assets', { path: asset.path })} title={asset.path}>
          <div className="unit-thumbnail">{asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} />
            : asset.kind === 'model' ? <ModelThumbnail path={asset.path} mtime={asset.mtime} size={asset.size} fallback={<Box size={28} aria-hidden="true" />} />
              : <AudioLines size={28} aria-hidden="true" />}</div>
          <strong>{asset.name}</strong><small>{kinds[asset.kind]} · {bytes(asset.size)}</small></a></li>)}</ul></section>}
      {unit.other.length > 0 && <section aria-label="單元其他檔案"><header className="unit-section-heading"><h2>其他檔案</h2><small>{number.format(unit.other.length)} 件</small></header>
        <ul className="unit-files">{unit.other.map(file => <li key={file.path}><a href={href('tree', { path: file.path })}>
          <code>{file.path}</code><small>{bytes(file.size)}</small><ArrowRight size={14} aria-hidden="true" /></a></li>)}</ul></section>}
      {!unit.docs.length && !unit.media.length && !unit.other.length && <Empty title="這個單元尚未收錄檔案" />}
    </div>
  </>;
}

export default function Units({ params }: { params: URLSearchParams }) {
  const typeId = params.get('type');
  const id = params.get('id');
  const list = useRead('units', []);
  const detail = useRead('unit', typeId && id ? [typeId, id] : null);
  const types = list.resource.state === 'ready' ? list.resource.data.types : null;
  const type = types?.find(item => item.id === typeId);
  const unit = detail.resource.state === 'ready' ? detail.resource.data : null;
  return <section className="work-main units-page">
    {id && type && <a className="unit-back" href={href('units', { type: type.id })}><ArrowLeft size={15} aria-hidden="true" />{type.label}目錄</a>}
    <PageHeading name={id && type ? type.label : '單元目錄'} title={unit ? <UnitTitle title={unit.title} /> : id && type ? id : type?.label ?? '專案單元'} />
    {list.resource.state === 'error' ? <Failure error={list.resource.error} retry={list.retry} /> : !types ? <Loading>讀取單元目錄…</Loading>
      : !type ? <><Empty title={typeId ? '找不到這個單元類型' : types.length ? '請選擇單元類型' : '尚未設定單元類型'} />
        {types.length > 0 && <nav className="unit-types" aria-label="單元類型">{types.map(item => <a key={item.id} href={href('units', { type: item.id })}>{item.label}<ArrowRight size={14} aria-hidden="true" /></a>)}</nav>}</>
      : !id ? <UnitBoard key={type.id} type={type} /> : detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} />
      : unit ? <Members unit={unit} type={type} /> : <Loading>讀取單元檔案…</Loading>}
  </section>;
}
