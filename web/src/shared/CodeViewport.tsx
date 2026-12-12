import { t } from '../i18n';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, CSSProperties, KeyboardEvent, UIEvent } from 'react';
import { flushSync } from 'react-dom';
import { spring } from '../design/motion';
import { codePages, linesPerPage } from './syntaxMarkup';
import type { HighlightedCode, SourcePage } from './syntaxMarkup';

function lineStep(pane: HTMLElement) {
  const page = pane.querySelector<HTMLElement>('.code-native-source > .code-page')!;
  return parseFloat(getComputedStyle(page).blockSize) / Number(page.style.getPropertyValue('--code-page-lines')) || 0;
}

export function centerCodeLine(pane: HTMLElement, line: number) {
  pane.scrollTop = (line - 0.5) * lineStep(pane) - pane.clientHeight / 2;
  pane.scrollLeft = 0;
}

const NativeSource = memo(function NativeSource({ content, pages }: { content: string; pages: SourcePage[] }) {
  return <code className="code-native-source">{pages.map(chunk => <span key={chunk.start} className="code-page"
    style={{ '--code-page-lines': chunk.lines } as CSSProperties}>{content.slice(chunk.start, chunk.end)}</span>)}</code>;
});

const PaintPage = memo(function PaintPage({ content, chunk, html, index }: {
  content: string; chunk: SourcePage; html?: string; index: number;
}) {
  return <span className="code-viewport-page" style={{ '--code-page-line': index * linesPerPage } as CSSProperties}>
    {html !== undefined ? <span dangerouslySetInnerHTML={{ __html: html }} /> : content.slice(chunk.start, chunk.end)}
  </span>;
});

const GutterPage = memo(function GutterPage({ index, lines }: { index: number; lines: number }) {
  return <span className="line-number" style={{ '--code-page-line': index * linesPerPage } as CSSProperties}>
    {Array.from({ length: lines }, (_, n) => index * linesPerPage + n + 1).join('\n')}
  </span>;
});

export function CodeViewport({ content, highlighted, line, late, pending }: {
  content: string; highlighted: HighlightedCode | null; line: number | null; late: boolean; pending: boolean;
}) {
  const pane = useRef<HTMLPreElement>(null);
  const surface = useRef<HTMLSpanElement>(null);
  const gutter = useRef<HTMLSpanElement>(null);
  const overlay = useRef<HTMLSpanElement>(null);
  const [keepOverlay, setKeepOverlay] = useState(pending);
  useLayoutEffect(() => {
    if (pending) { setKeepOverlay(true); return; }
    if (!keepOverlay) return;
    const timing = spring('smooth');
    if (!timing.duration) { setKeepOverlay(false); return; }
    const out = overlay.current!.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' });
    const enter = [surface.current!, gutter.current!].map(node => node.animate([{ opacity: 0 }, { opacity: 1 }], timing));
    out.onfinish = () => setKeepOverlay(false);
    return () => { out.cancel(); for (const animation of enter) animation.cancel(); };
  }, [pending, keepOverlay]);
  const { pages, sample: widthSample } = useMemo(() => codePages(content), [content]);
  const lines = (pages.length - 1) * linesPerPage + pages[pages.length - 1].lines;
  const [view, setView] = useState({ top: 0, left: 0, height: 0, width: 0, lineHeight: 0 });
  useLayoutEffect(() => {
    const pre = pane.current!;
    const sample = () => setView(current => {
      const height = pre.clientHeight;
      const width = pre.clientWidth;
      const lineHeight = lineStep(pre);
      const top = pre.scrollTop, left = pre.scrollLeft;
      return height === current.height && width === current.width && lineHeight === current.lineHeight && top === current.top && left === current.left
        ? current : { height, width, lineHeight, top, left };
    });
    if (line !== null && line > 0 && line <= lines) centerCodeLine(pre, line);
    sample();
    const observer = new ResizeObserver(sample);
    observer.observe(pre);
    return () => observer.disconnect();
  }, [content, line, lines]);
  useLayoutEffect(() => {
    if (highlighted && late && surface.current) {
      const reveal = surface.current.animate([{ '--code-tint': '0%' }, { '--code-tint': '100%' }], spring('snappy'));
      return () => reveal.cancel();
    }
  }, [highlighted, late]);
  function onScroll(event: UIEvent<HTMLPreElement>) {
    const { scrollTop: top, scrollLeft: left } = event.currentTarget;
    if (view.top !== top || view.left !== left) flushSync(() => setView(current => ({ ...current, top, left })));
  }
  function onKeyDown(event: KeyboardEvent<HTMLPreElement>) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'a') return;
    const native = event.currentTarget.querySelector('.code-native-source')!;
    event.preventDefault();
    native.ownerDocument.getSelection()?.selectAllChildren(native);
  }
  function onCopy(event: ClipboardEvent<HTMLPreElement>) {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const native = event.currentTarget.querySelector('.code-native-source')!;
    if (!native.contains(range.commonAncestorContainer)) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', range.toString());
  }
  const pageHeight = view.lineHeight * linesPerPage;
  const first = pageHeight ? Math.max(0, Math.floor(view.top / pageHeight) - 1) : 0;
  const end = pageHeight ? Math.min(pages.length, Math.ceil((view.top + view.height) / pageHeight) + 1) : 1;
  const paint = pages.slice(first, end);
  const target = line !== null && line > 0 && line <= lines ? line : null;
  return <div className="code-preview-frame" style={{ '--code-gutter-width': `${String(lines).length + 3.5}ch` } as CSSProperties}>
    <pre className="code-preview code-viewport" tabIndex={0} aria-label={pending ? t.shared.general.preparingCode : t.shared.codeViewport.scrollableSource} aria-busy={pending || undefined}
    onKeyDown={onKeyDown} onScroll={onScroll} onCopy={onCopy} ref={pane}>
    <span className="code-viewport-track" data-width-sample={widthSample} style={{
      '--code-total-lines': lines, '--code-view-width': `${view.width}px`,
      '--code-view-height': `${view.height}px`, '--code-scroll-top': `${view.top}px`, '--code-scroll-left': `${view.left}px`,
    } as CSSProperties}>
      <span className="code-viewport-surface source-code" aria-hidden="true" inert><span className="code-glyphs" ref={surface}>
        {target !== null && <span className="code-line-band" data-marked={target} style={{ '--code-page-line': target - 1 } as CSSProperties} />}
        {paint.map((chunk, i) => <PaintPage key={chunk.start} content={content} chunk={chunk} html={highlighted?.chunks[first + i].html} index={first + i} />)}
      </span></span>
      <NativeSource content={content} pages={pages} />
      <span className="code-viewport-gutter" aria-hidden="true" inert><span className="code-glyphs" ref={gutter}>
        {paint.map((chunk, i) => <GutterPage key={chunk.start} lines={chunk.lines} index={first + i} />)}
      </span></span>
    </span>
    </pre>
    {(pending || keepOverlay) && <span ref={overlay} className="code-loading-overlay" aria-hidden="true" inert><span className="code-loading-rows skeleton-block" /></span>}
  </div>;
}
