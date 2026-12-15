import { percent, t } from '../i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { ArrowLeftRight, Contrast, Equal, EqualNot, Link2, LoaderCircle, Scan, SplitSquareHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import type { AssetItem } from '@contract';
import { thumbUrl } from '../api';
import { Button, Dialog } from '../design/ui';
import { prepareImage, preparedImage } from './imagePreparation';
import { fullImageUrl } from './imageUrls';
import { fitComparison, fittedView, positionComparison, sameImageSize, zoomComparison } from './comparisonView';
import type { ImageSize } from './comparisonView';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { useHoverIntent } from './hoverIntent';

export interface ComparisonImage { id: string; name: string; src: string; fallback?: string; label?: string; filePath?: string; copyPath?: string }

export function assetComparisonImage(item: Pick<AssetItem, 'path' | 'name' | 'mtime'>): ComparisonImage {
  return { id: item.path, filePath: item.path, name: item.name, src: fullImageUrl(item.path, item.mtime), fallback: thumbUrl(item.path, 1024, item.mtime) };
}

type Picture = { item: ComparisonImage; image: HTMLImageElement | null | undefined };

function readComparisonImage(item: ComparisonImage) {
  const original = preparedImage(item.src);
  return original === null && item.fallback ? preparedImage(item.fallback) : original;
}
function readPicture(item: ComparisonImage): Picture {
  return { item, image: readComparisonImage(item) };
}
async function preparePicture(item: ComparisonImage) {
  await prepareImage(item.src);
  if (preparedImage(item.src) === null && item.fallback) await prepareImage(item.fallback);
  return readPicture(item);
}
const dimensions = (image: HTMLImageElement): ImageSize => ({ width: image.naturalWidth, height: image.naturalHeight });

interface Props { items: readonly ComparisonImage[]; initial?: readonly ComparisonImage[]; differences?: boolean }

export function ComparisonTrigger({ items, initial, differences, disabled, className, label = t.shared.imageComparison.compareSideBySide }: Props & {
  disabled?: boolean; className?: string; label?: string;
}) {
  const [request, setRequest] = useState<{ pair: readonly ComparisonImage[]; preparing: boolean } | null>(null);
  const triggerId = `image-compare-trigger-${useId()}`;
  const preparing = request?.preparing ?? false;
  useHoverIntent(`#${CSS.escape(triggerId)}:not(:disabled)`, () => {
    if (request) return;
    for (const item of initial ?? items.slice(0, 2)) void preparePicture(item);
  });
  function close() { setRequest(null); }
  function toggle() {
    if (request) {
      if (preparing) close();
      return;
    }
    const pair = initial ?? items.slice(0, 2);
    const next = { pair, preparing: pair.some(item => readComparisonImage(item) === undefined) };
    setRequest(next);
    if (next.preparing) void Promise.all(pair.map(preparePicture)).then(() => {
      setRequest(current => current === next ? { pair, preparing: false } : current);
    });
  }
  return <><Button id={triggerId} className={className} disabled={disabled} aria-busy={preparing || undefined} aria-haspopup="dialog"
    onClick={toggle} onKeyDown={event => {
      if (!preparing || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    {preparing ? <LoaderCircle size={16} className="spinning" aria-hidden="true" /> : <SplitSquareHorizontal size={16} aria-hidden="true" />}
    <span className="image-compare-trigger-label">
      <span aria-hidden={preparing}>{label}</span>
      <span aria-hidden={!preparing}>{t.shared.imageComparison.preparing}</span>
    </span>
  </Button>
    {request && !preparing && <Dialog title={t.shared.imageComparison.compareSideBySide} open onClose={close} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); }
    }}>
      <ImageComparison items={items} initial={request.pair} differences={differences} />
    </Dialog>}</>;
}

export function ImageComparison({ items, initial, differences = false }: Props) {
  const first = initial ?? items.slice(0, 2);
  const [pictures, setPictures] = useState(() => first.map(readPicture));
  const [highlight, setHighlight] = useState(false);
  const [view, setView] = useState(fittedView);
  const [pane, setPane] = useState<ImageSize | null>(null);
  const [loading, setLoading] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const firstPane = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const sizes = useMemo(() => pictures.flatMap(({ image }) => image ? [dimensions(image)] : []), [pictures]);
  const paired = pictures.length === 2;
  const alignedSize = paired && sameImageSize(sizes[0], sizes[1]);
  const diff = differences && alignedSize && highlight;
  const fit = pane && sizes.length ? fitComparison(pane, sizes) : 1;
  const scale = view.zoom ?? fit;
  const position = pane ? positionComparison(view, pane, sizes, scale) : view;
  const canPan = !!pane && sizes.some(size => size.width * scale > pane.width + 1 || size.height * scale > pane.height + 1);
  const pending = pictures.some(({ image }) => image === undefined);

  useEffect(() => {
    if (!pending) return;
    let current = true;
    void Promise.all(pictures.map(({ item }) => preparePicture(item))).then(next => { if (current) setPictures(next); });
    return () => { current = false; };
  }, [pending, pictures]);
  useLayoutEffect(() => {
    const box = firstPane.current;
    if (!box) return;
    const measure = () => {
      const width = box.clientWidth, height = box.clientHeight;
      if (width && height) setPane(old => old?.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const node = stage.current;
    if (!node || !pane || !sizes.length || pending) return;
    const wheel = (event: WheelEvent) => {
      const target = event.target instanceof Element && event.target.closest('.image-compare-pane');
      if (!target) return;
      event.preventDefault();
      const area = target.getBoundingClientRect();
      const scroll = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pane.height : 1);
      setView(old => zoomComparison(old, pane, sizes, Math.exp(-scroll / 400),
        event.clientX - area.left - area.width / 2, event.clientY - area.top - area.height / 2));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [pane, sizes, pending]);

  const magnify = (factor: number) => { if (pane && sizes.length) setView(old => zoomComparison(old, pane, sizes, factor)); };
  const translate = (x: number, y: number) => {
    if (pane && canPan) setView(old => positionComparison(old, pane, sizes, old.zoom ?? fit, x, y));
  };
  const swap = () => { if (paired && !pending && !loading) setPictures(old => [old[1], old[0]]); };
  async function choose(side: number, id: string) {
    const item = items.find(candidate => candidate.id === id);
    if (!item || loading) return;
    if (id === pictures[1 - side]?.item.id) { swap(); return; }
    setLoading(true);
    const picture = await preparePicture(item);
    setPictures(old => side === 0 ? [picture, old[1]] : [old[0], picture]);
    setLoading(false);
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.target instanceof Element && event.target.closest('select, input'))) return;
    const key = event.key.toLowerCase();
    switch (key) {
      case 'arrowleft': translate(-48, 0); break;
      case 'arrowright': translate(48, 0); break;
      case 'arrowup': translate(0, -48); break;
      case 'arrowdown': translate(0, 48); break;
      case '+': case '=': magnify(1.25); break;
      case '-': magnify(0.8); break;
      case '0': setView(fittedView); break;
      case 's': if (!event.repeat) swap(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  function grab(event: PointerEvent<HTMLDivElement>) {
    if (!canPan || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const start = pointer.current;
    if (start?.id !== event.pointerId) return;
    translate(event.clientX - start.x, event.clientY - start.y);
    start.x = event.clientX; start.y = event.clientY;
  }
  function art({ item, image }: Picture, layer?: string) {
    if (!image || !pane) return image === null && !layer ? <p role="status" className="image-compare-unavailable">{t.shared.imageComparison.imageUnavailable}</p> : null;
    return <img className={layer} src={image.src} alt={layer === 'compare-difference' ? '' : item.name} draggable={false}
      style={{ width: image.naturalWidth * scale, height: image.naturalHeight * scale }} />;
  }

  function target(item: ComparisonImage, index: number) {
    return diff && index === 1 ? {} : { 'data-file-path': item.filePath, 'data-copy-path': item.copyPath };
  }

  useCommandSection({
    title: t.shared.imageComparison.imageComparison,
    shortcuts: [
      { keys: ['←', '↑', '→', '↓'], label: t.shared.imageComparison.panImage },
      { keys: ['+', '−'], label: t.shared.imageComparison.zoomInOrOut },
      { keys: ['0'], label: t.shared.imageComparison.fitWindow },
      ...paired ? [{ keys: ['S'], label: t.shared.imageComparison.swapSides }] : [],
    ],
  }, sectionLevel.overlay, stage);
  return <div className="image-comparison" onKeyDown={keys} data-paired={paired || undefined} aria-label={t.shared.imageComparison.imageComparison}>
    <div className="image-compare-tools">
      <div className="image-compare-zoom" role="group" aria-label={t.shared.imageComparison.synchronizedZoom}>
        {paired && <Link2 size={20} aria-hidden="true" />}
        <Button className="quiet" title={t.shared.imageComparison.zoomOutShortcut} aria-label={t.shared.imageComparison.zoomOut} disabled={!sizes.length || pending} onClick={() => magnify(0.8)}><ZoomOut size={16} /></Button>
        <output aria-label={t.shared.imageComparison.bothZoomLevels}>{pane && sizes.length ? percent.format(Math.round(scale * 100) / 100) : '—'}</output>
        <Button className="quiet" title={t.shared.imageComparison.zoomInShortcut} aria-label={t.shared.imageComparison.zoomIn} disabled={!sizes.length || pending} onClick={() => magnify(1.25)}><ZoomIn size={16} /></Button>
        <Button className="quiet" title={t.shared.imageComparison.fitWindowShortcut} onClick={() => setView(fittedView)}><Scan size={16} />{t.shared.imageComparison.fitWindow}</Button>
      </div>
      <div className="image-compare-actions">
        {paired && <Button className="quiet" title={t.shared.imageComparison.swapSidesShortcut} disabled={loading || pending} onClick={swap}><ArrowLeftRight size={16} />{t.shared.imageComparison.swapSides}</Button>}
        {differences && alignedSize && <Button className="quiet" aria-pressed={diff} onClick={() => setHighlight(!highlight)}><Contrast size={16} />{diff ? t.shared.imageComparison.backToSideBySide : t.shared.imageComparison.markDifferences}</Button>}
        {differences && !pending && sizes.length === 2 && !alignedSize && <EqualNot size={20} role="img" className="alert-ink" aria-label={t.shared.imageComparison.differentDimensions} />}
        {diff && <span className="image-compare-legend" role="img" aria-label={t.shared.imageComparison.diffLegend}>
          <Equal size={20} aria-hidden="true" /><EqualNot size={20} aria-hidden="true" />
        </span>}
      </div>
    </div>
    <div className="image-compare-headings">{pictures.map(({ item, image }, index) => {
      const side = index === 0 ? t.shared.imageComparison.leftImage : t.shared.imageComparison.rightImage;
      return <div className="image-compare-heading" key={index} {...target(item, index)}><div className="image-compare-caption"><b>{diff && index === 1 ? t.shared.imageComparison.difference : item.label ?? (paired ? side : t.shared.general.image)}</b>
        {image && <small>{image.getAttribute('src') === item.fallback ? t.shared.imageComparison.thumbnailPrefix : ''}{image.naturalWidth} × {image.naturalHeight}</small>}</div>
        {items.length > 2 ? <select aria-label={t.shared.imageComparison.chooseSide(side)} value={item.id} aria-busy={loading || undefined} onChange={event => void choose(index, event.currentTarget.value)}>
          {items.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select> : <strong title={item.name}>{item.name}</strong>}</div>;
    })}</div>
    <div className="image-compare-stage" ref={stage} data-pan={canPan || undefined} data-difference={diff || undefined}
      style={{ '--compare-x': `${position.x * scale}px`, '--compare-y': `${position.y * scale}px` } as CSSProperties}>
      {pictures.map((picture, index) => <div className="image-compare-pane" key={index} ref={index === 0 ? firstPane : undefined} tabIndex={0}
        {...target(picture.item, index)}
        aria-label={t.shared.imageComparison.imageSideLabel(paired ? index === 0 ? t.shared.imageComparison.leftImage : t.shared.imageComparison.rightImage : t.shared.general.image, picture.item.name)} onPointerDown={grab} onPointerMove={drag}
        onLostPointerCapture={() => { pointer.current = null; }}>
        {diff && index === 1 ? <>{art(pictures[0], 'compare-reference')}{art(picture, 'compare-difference')}</> : art(picture)}
      </div>)}
    </div>
    <span className="visually-hidden">{t.shared.imageComparison.compareHint(paired, '＋', '−', '↑', '↓', '←', '→')}</span>
  </div>;
}
