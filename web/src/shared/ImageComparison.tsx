import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { ArrowLeftRight, Contrast, LoaderCircle, Scan, SplitSquareHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import type { AssetItem } from '@contract';
import { fileUrl, thumbUrl } from '../api';
import { Button, Dialog } from '../design/ui';
import { prepareImage, preparedImage } from './imagePreparation';
import { fitComparison, fittedView, positionComparison, sameImageSize, zoomComparison } from './comparisonView';
import type { ImageSize } from './comparisonView';
import { number } from './format';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { useHoverIntent } from './hoverIntent';

export interface ComparisonImage { id: string; name: string; src: string; fallback?: string; label?: string }

export function assetComparisonImage(item: Pick<AssetItem, 'path' | 'name' | 'mtime'>): ComparisonImage {
  return { id: item.path, name: item.name, src: fileUrl(item.path, item.mtime), fallback: thumbUrl(item.path, 1024, item.mtime) };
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

export function ComparisonTrigger({ items, initial, differences, disabled, className, label = '並排比較' }: Props & {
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
      <span aria-hidden={!preparing}>準備中…</span>
    </span>
  </Button>
    {request && !preparing && <Dialog title="並排比較" open onClose={close} onKeyDown={event => {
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
    if (!image || !pane) return image === null && !layer ? <p role="status" className="image-compare-unavailable">這張圖片無法預覽</p> : null;
    return <img className={layer} src={image.src} alt={layer === 'compare-difference' ? '' : item.name} draggable={false}
      style={{ width: image.naturalWidth * scale, height: image.naturalHeight * scale }} />;
  }

  useCommandSection({
    title: '圖片比對',
    shortcuts: [
      { keys: ['←', '↑', '→', '↓'], label: '平移圖片' },
      { keys: ['+', '−'], label: '放大或縮小' },
      { keys: ['0'], label: '適合畫面' },
      ...paired ? [{ keys: ['S'], label: '交換左右' }] : [],
    ],
  }, sectionLevel.overlay, stage);
  return <div className="image-comparison" onKeyDown={keys} data-paired={paired || undefined} aria-label="圖片比對">
    <div className="image-compare-tools">
      <div className="image-compare-zoom" role="group" aria-label="同步縮放">
        <Button className="quiet" title="縮小（−）" aria-label="縮小" disabled={!sizes.length || pending} onClick={() => magnify(0.8)}><ZoomOut size={16} /></Button>
        <output aria-label="兩側縮放比例">{pane && sizes.length ? `${number.format(Math.round(scale * 100))}%` : '—'}</output>
        <Button className="quiet" title="放大（＋）" aria-label="放大" disabled={!sizes.length || pending} onClick={() => magnify(1.25)}><ZoomIn size={16} /></Button>
        <Button className="quiet" title="適合畫面（0）" onClick={() => setView(fittedView)}><Scan size={16} />適合畫面</Button>
      </div>
      <div className="image-compare-actions">
        {paired && <Button className="quiet" title="交換左右（S）" disabled={loading || pending} onClick={swap}><ArrowLeftRight size={16} />交換左右</Button>}
        {differences && alignedSize && <Button className="quiet" aria-pressed={diff} onClick={() => setHighlight(!highlight)}><Contrast size={16} />{diff ? '返回並排' : '已對齊，標出差異'}</Button>}
      </div>
    </div>
    <div className="image-compare-headings">{pictures.map(({ item, image }, index) => {
      const side = index === 0 ? '左圖' : '右圖';
      return <div className="image-compare-heading" key={index}><div className="image-compare-caption"><b>{diff && index === 1 ? '差異' : item.label ?? (paired ? side : '圖片')}</b>
        {image && <small>{image.getAttribute('src') === item.fallback ? '縮圖 · ' : ''}{image.naturalWidth} × {image.naturalHeight}</small>}</div>
        {items.length > 2 ? <select aria-label={`選擇${side}`} value={item.id} aria-busy={loading || undefined} onChange={event => void choose(index, event.currentTarget.value)}>
          {items.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select> : <strong title={item.name}>{item.name}</strong>}</div>;
    })}</div>
    <div className="image-compare-stage" ref={stage} data-pan={canPan || undefined} data-difference={diff || undefined}
      style={{ '--compare-x': `${position.x * scale}px`, '--compare-y': `${position.y * scale}px` } as CSSProperties}>
      {pictures.map((picture, index) => <div className="image-compare-pane" key={index} ref={index === 0 ? firstPane : undefined} tabIndex={0}
        aria-label={`${paired ? index === 0 ? '左圖' : '右圖' : '圖片'}：${picture.item.name}`} onPointerDown={grab} onPointerMove={drag}
        onLostPointerCapture={() => { pointer.current = null; }}>
        {diff && index === 1 ? <>{art(pictures[0], 'compare-reference')}{art(picture, 'compare-difference')}</> : art(picture)}
      </div>)}
    </div>
    <footer className="image-compare-hint"><span>{paired ? '兩邊一起縮放與平移' : '縮放與平移'} · 滾輪或 <kbd>＋</kbd>／<kbd>−</kbd> 縮放 · 拖曳或 <kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> 平移</span>
      {differences && !pending && sizes.length === 2 && <span>{diff ? '黑色代表相同，亮處代表有變化。' : alignedSize ? '確認位置對齊後，可標出差異。' : '尺寸不同，保留並排。'}</span>}</footer>
  </div>;
}
