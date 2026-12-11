import { t } from '../i18n';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PreviewPage, PreviewPlugin } from '@contract';
import { previewFrameUrl, UserFacingError } from '../api';
import { useHeld, useRead } from '../api/hooks';
import type { Resource } from '../api/hooks';
import { useSwitchMotion } from '../design/motion';
import { Button, Skeleton } from '../design/ui';
import { imageState, prepareImage, watchImage } from './imagePreparation';
import { extension, shown } from './PluginPanels';
import { Failure } from './ui';
import './pluginPanels.css';

export function previewApplies(previewers: readonly PreviewPlugin[], path: string | null) {
  if (!path) return false;
  const ext = extension(path);
  return previewers.some(previewer => previewer.extensions.some(value => value.toLowerCase() === ext));
}

export type PluginPreviewRead = { resource: Resource<PreviewPage>; retry: () => void };

export function usePluginPreview(path: string | null, page: number): PluginPreviewRead {
  const { resource, retry } = useRead('preview', path ? [path, page] : null);
  const frame = resource.state === 'ready' ? resource.data.frame : null;
  const source = path && frame ? previewFrameUrl(path, page, frame) : null;
  const subscribe = useCallback((notify: () => void) => source ? watchImage(source, notify) : () => {}, [source]);
  const image = useSyncExternalStore(subscribe, () => source ? imageState(source) : 'ready');
  useEffect(() => { if (source && image === 'pending') void prepareImage(source); }, [source, image]);
  return {
    resource: image === 'pending' ? { state: 'loading' } : image === 'failed' ? { state: 'error', error: new UserFacingError(t.shared.pluginPreview.previewPageFailed) } : resource,
    retry,
  };
}

export function PagedPreview({ path }: { path: string }) {
  const [page, setPage] = useState(1);
  const current = usePluginPreview(path, page);
  const held = useHeld(current.resource);
  const frame = useRef<HTMLDivElement>(null);
  const shownPage = held.state === 'ready' ? held.data.page : null;
  useSwitchMotion(frame, shownPage);
  if (held.state === 'loading') return <Skeleton variant="media" label={t.shared.pluginPreview.loadingPreview} />;
  if (held.state === 'error') return <Failure error={held.error} retry={current.retry} />;
  const data = held.data;
  const count = data.page_count ?? 1;
  const go = (next: number) => setPage(Math.min(count, Math.max(1, next)));
  return <div className="plugin-preview" tabIndex={count > 1 ? 0 : undefined} aria-label={t.shared.pluginPreview.filePreview} onKeyDown={event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      go(page + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  }}>
    {count > 1 && data.frame && <nav className="plugin-preview-pager" aria-label={t.shared.pluginPreview.pagination}>
      <Button className="icon-button" aria-label={t.common.previous} disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeft size={16} aria-hidden="true" /></Button>
      <span role="status">{t.shared.pluginPreview.rawPageProgress(data.page, count)}</span>
      <Button className="icon-button" aria-label={t.common.next} disabled={page >= count} onClick={() => go(page + 1)}><ChevronRight size={16} aria-hidden="true" /></Button>
    </nav>}
    {data.frame
      ? <div ref={frame} className="plugin-preview-frame" style={{ aspectRatio: `${data.width} / ${data.height}` }}>
        <img src={previewFrameUrl(path, data.page, data.frame)} alt={t.shared.pluginPreview.pageLabel(data.page)} width={data.width ?? undefined} height={data.height ?? undefined} />
      </div>
      : <div ref={frame} className="plugin-table"><table>
        <thead><tr>{(data.columns ?? []).map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
        <tbody>{(data.rows ?? []).map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{shown(cell)}</td>)}</tr>)}</tbody>
      </table></div>}
  </div>;
}
