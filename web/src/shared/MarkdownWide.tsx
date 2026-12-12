import { Children, cloneElement, isValidElement, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Expand } from 'lucide-react';
import { Button, Dialog } from '../design/ui';
import { t } from '../i18n';

function copyWithoutIds(children: ReactNode): ReactNode {
  return Children.map(children, child => {
    if (!isValidElement<{ id?: string; children?: ReactNode }>(child)) return child;
    const { id, children } = child.props;
    if (id === undefined && children == null) return child;
    return cloneElement(child, id === undefined ? undefined : { id: undefined }, copyWithoutIds(children));
  });
}

export function followsLink(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.defaultPrevented;
}

export function MarkdownWide({ children, diagramAlt }: { children: ReactNode; diagramAlt?: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => setOverflowing(element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  const close = () => setWide(false);
  const diagram = diagramAlt !== undefined;
  const block = diagram ? 'markdown-mermaid' : 'markdown-table';
  const title = diagram ? t.shared.mermaidPreview.wideDiagram : t.shared.markdownPreview.wideTable;
  const label = diagram ? t.shared.mermaidPreview.scrollableDiagram(diagramAlt) : t.shared.markdownPreview.scrollableTable;
  return <div className={block}>
    {(overflowing || wide) && <div className="markdown-wide-tools">
      <Button className="markdown-expand" aria-haspopup="dialog" title={title} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setWide(true);
      }}><Expand size={14} aria-hidden="true" />{t.shared.markdownPreview.wideView}</Button>
    </div>}
    <div ref={scroller} className={`${block}-scroll`} tabIndex={overflowing ? 0 : undefined}
      role={diagram ? 'img' : overflowing ? 'region' : undefined} aria-label={overflowing ? label : diagramAlt}>{children}</div>
    {wide && <Dialog title={title} open onClose={close} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); }
    }}>
      <div className={`markdown-wide ${block}-wide`} tabIndex={0} role={diagram ? 'img' : 'region'}
        aria-label={diagram ? label : t.shared.markdownPreview.fullScrollableTable}
        onClick={event => {
          if (followsLink(event) && event.target instanceof HTMLElement && event.target.closest('a[href]:not([target])')) close();
        }}>{diagram ? children : copyWithoutIds(children)}</div>
    </Dialog>}
  </div>;
}
