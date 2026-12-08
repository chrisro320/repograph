import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, CSSProperties, UIEvent } from 'react';
import { flushSync } from 'react-dom';
import { spring } from '../design/motion';
import { codePages, linesPerPage, syntaxMarkup } from './syntaxMarkup';
import type { HighlightedCode, SourcePage } from './syntaxMarkup';

export function centerCodeLine(pane: HTMLElement, line: number) {
  const style = getComputedStyle(pane);
  pane.scrollTop = parseFloat(style.paddingBlockStart) + (line - 0.5) * parseFloat(style.lineHeight) - pane.clientHeight / 2;
  pane.scrollLeft = 0;
}

function selectedPage(node: Node | null, pane: HTMLElement) {
  const page = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-code-page]');
  return page && pane.contains(page) ? page : null;
}

function sourceOffset(node: Node, offset: number, pane: HTMLElement, pages: SourcePage[]) {
  const page = selectedPage(node, pane);
  const source = page?.querySelector('.code-page-source');
  if (!page || !source?.contains(node)) return null;
  const before = pane.ownerDocument.createRange();
  before.selectNodeContents(source);
  before.setEnd(node, offset);
  return pages[Number(page.dataset.codePage)].start + before.toString().length;
}

const PaintPage = memo(function PaintPage({ content, chunk, index, highlighted, line }: {
  content: string; chunk: SourcePage; index: number; highlighted: HighlightedCode | null; line: number | null;
}) {
  const first = index * linesPerPage + 1;
  const target = line !== null && line >= first && line < first + chunk.lines ? line : null;
  const gutter = Array.from({ length: chunk.lines }, (_, n) => first + n).join('\n');
  let markStart = chunk.start;
  let markEnd = chunk.end;
  if (target !== null) {
    for (let n = first; n < target; n++) markStart = content.indexOf('\n', markStart) + 1;
    const newline = content.indexOf('\n', markStart);
    markEnd = newline === -1 ? chunk.end : newline > markStart && content[newline - 1] === '\r' ? newline - 1 : newline;
  }
  function slice(from: number, to: number, html?: string) {
    if (from === to) return null;
    return highlighted ? <span dangerouslySetInnerHTML={{ __html: html ?? syntaxMarkup(content, highlighted.runs, from, to) }} /> : content.slice(from, to);
  }
  return <span className="code-viewport-page" data-code-page={index} style={{ '--code-page-line': first - 1 } as CSSProperties}>
    <span className="line-number" aria-hidden="true">{gutter}</span>
    <span className="code-page-source">{target === null ? slice(chunk.start, chunk.end, highlighted?.chunks[index].html)
      : <>{slice(chunk.start, markStart)}<span className="code-marked" data-marked>{slice(markStart, markEnd)}</span>{slice(markEnd, chunk.end)}</>}</span>
  </span>;
});

export function CodeViewport({ content, highlighted, line, late }: {
  content: string; highlighted: HighlightedCode | null; line: number | null; late: boolean;
}) {
  const pane = useRef<HTMLPreElement>(null);
  const surface = useRef<HTMLElement>(null);
  const plain = useMemo(() => highlighted ? null : codePages(content), [content, highlighted]);
  const pages = highlighted?.chunks ?? plain!.pages;
  const lines = (pages.length - 1) * linesPerPage + pages[pages.length - 1].lines;
  const [view, setView] = useState({ top: 0, height: 0, lineHeight: 0, pinned: [] as number[] });
  useLayoutEffect(() => {
    const pre = pane.current!;
    const sample = () => setView(current => {
      const height = pre.clientHeight;
      const lineHeight = parseFloat(getComputedStyle(pre).lineHeight);
      const top = pre.scrollTop;
      return height === current.height && lineHeight === current.lineHeight && top === current.top ? current : { ...current, height, lineHeight, top };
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
    const pre = event.currentTarget;
    const top = pre.scrollTop;
    if (view.top === top) return;
    const selection = pre.ownerDocument.getSelection();
    const pinned: number[] = [];
    if (selection && !selection.isCollapsed) {
      for (const node of [selection.anchorNode, selection.focusNode]) {
        const page = selectedPage(node, pre);
        if (page) pinned.push(Number(page.dataset.codePage));
      }
    }
    flushSync(() => setView(current => ({ ...current, top, pinned })));
  }
  function onCopy(event: ClipboardEvent<HTMLPreElement>) {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (!selection?.anchorNode || !selection.focusNode || selection.isCollapsed) return;
    const from = sourceOffset(selection.anchorNode, selection.anchorOffset, event.currentTarget, pages);
    const to = sourceOffset(selection.focusNode, selection.focusOffset, event.currentTarget, pages);
    if (from === null || to === null) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', content.slice(Math.min(from, to), Math.max(from, to)));
  }
  const pageHeight = view.lineHeight * linesPerPage;
  const first = pageHeight ? Math.max(0, Math.floor(view.top / pageHeight) - 1) : 0;
  const end = pageHeight ? Math.min(pages.length, Math.ceil((view.top + view.height) / pageHeight) + 1) : 1;
  const visible = new Set(view.pinned);
  for (let i = first; i < end; i++) visible.add(i);
  return <pre className="code-preview code-viewport" tabIndex={0} aria-label="原文，可上下及左右捲動" onScroll={onScroll} onCopy={onCopy} ref={pane}>
    <span className="code-viewport-track" data-width-sample={highlighted?.sample ?? plain!.sample} style={{
      '--code-total-lines': lines, '--code-gutter-width': `${String(lines).length + 3.5}ch`,
    } as CSSProperties}>
      <code ref={surface} className="code-viewport-surface source-code" style={{ '--code-view-height': `${view.height}px`, '--code-scroll-top': `${view.top}px` } as CSSProperties}>
        {[...visible].sort((a, b) => a - b).map(index => pages[index] && <PaintPage key={index} content={content} chunk={pages[index]} index={index} highlighted={highlighted} line={line} />)}
      </code>
    </span>
  </pre>;
}
