import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSwitchMotion } from '../../design/motion';
import { Button } from '../../design/ui';
import { t } from '../../i18n';
import { bytes, number } from '../../shared/format';
import { cleanupPageSize } from './model';

export function Size({ value }: { value: number }) {
  return <span className="cleanup-size"><strong>{bytes(value)}</strong>
    {value >= 1024 && <small>{number.format(value)} B</small>}</span>;
}

export function Pages<T>({ items, label, children }: { items: readonly T[]; label: string; children: (page: readonly T[]) => ReactNode }) {
  const [requested, setPage] = useState(0);
  const perPage = cleanupPageSize, pages = Math.ceil(items.length / perPage), page = Math.min(requested, Math.max(0, pages - 1));
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, page);
  return <><div ref={content}>{children(pages <= 1 ? items : items.slice(page * perPage, (page + 1) * perPage))}</div>
    {pages > 1 && <nav className="cleanup-pages" aria-label={t.cleanup.pagination(label)}>
      <Button className="quiet" aria-label={t.cleanup.previousPage(label)} disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></Button>
      <span aria-live="polite">{t.cleanup.pageCount(page + 1, pages)}</span>
      <Button className="quiet" aria-label={t.cleanup.nextPage(label)} disabled={page === pages - 1} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></Button>
    </nav>}</>;
}

export function Paths({ title, paths, current = false }: { title: string; paths: readonly string[]; current?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!paths.length) return null;
  const pathProps = (path: string) => current ? { 'data-file-path': path } : { 'data-copy-path': path };
  if (paths.length <= 2) return <div className="cleanup-path-note"><span>{title}</span>
    {paths.map((path, i) => <span key={path}>{i > 0 && t.cleanup.pathSeparator}<code {...pathProps(path)} tabIndex={0}>{path}</code></span>)}</div>;
  return <details className="cleanup-path-note" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t.cleanup.pathCount(title, paths.length)}</summary>
    {open && <Pages items={paths} label={title}>{page => <ul>{page.map(path => <li key={path}><code {...pathProps(path)} tabIndex={0}>{path}</code></li>)}</ul>}</Pages>}
  </details>;
}
