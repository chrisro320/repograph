import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ListChecks, LoaderCircle, X } from 'lucide-react';
import type { AssetItem, PlannedItem, ReviewField, TaxNode } from '@contract';
import { useAssetPages, useMeta } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { api } from '../../api';
import type { AssetQuery } from '../../api';
import { Empty, Loading } from '../../design/ui';
import { Failure } from '../../shared/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import type { CategoryIndex } from '../../shared/taxonomy';
import { plannedKind } from './galleryQuery';
import type { OrphanClass } from './galleryQuery';

import { AssetPlate, PlannedPlate } from './GalleryPlates';
import type { CardStamp } from './GalleryPlates';
import { GallerySelection, matchesGroup, onlyPlans, watchSelectionScope } from './gallerySelection';
import type { OrphanGroups } from './gallerySelection';
import { SelectionBar } from './SelectionBar';
import { CreateSet } from './CreateSet';
import { AddToSet } from './AddToSet';
import { SetPlate } from './SetPlate';

const emptyAssets: AssetItem[] = [];

export function GalleryWall({ query, plans, orphanClass, orphanGroups, revision, readonlyReason, stamp, selected, assetUrl, planUrl, setUrl, rememberOrigin,
  categories, nodes, maxLeaf, reviewFields, tools, suggestionTools, tagClearHref, page: collapsedPage, shown: collapsedShown, pages, onOpenSet }: {
  tools: ReactNode; suggestionTools: ReactNode; revision: string | null; readonlyReason: string | null; categories: CategoryIndex; reviewFields: ReviewField[];
  nodes: TaxNode[]; maxLeaf: number | null;
  tagClearHref: string | null;
  query: AssetQuery; plans: PlannedItem[]; orphanClass: OrphanClass | null; orphanGroups: OrphanGroups;
  stamp: CardStamp | null; selected: string; assetUrl: (path: string, preview?: boolean) => string; planUrl: (id: string) => string;
  setUrl: (id: string) => string; onOpenSet: (id: string, snapshot: string) => void;
  page: { total: number } | null; shown: AssetItem[];
  pages: { resource: Resource<unknown>; hasNext: boolean; loadingNext: boolean; errorNext: unknown; more: () => void; retry: () => void };
  rememberOrigin: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const [setDialog, setSetDialog] = useState<'create' | 'join' | null>(null);
  const { generation, meta, refresh } = useMeta();
  const [selection] = useState(() => new GallerySelection(api, () => window.location.hash));
  const state = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const selectingFiles = !!state.draft && query.sets === 'collapse' && !onlyPlans(query);
  const fileQuery = useMemo(() => query.sets ? { ...query, sets: undefined } : query, [query]);
  const filePages = useAssetPages(selectingFiles ? fileQuery : null);
  const { resource, hasNext, loadingNext, errorNext, more, retry } = selectingFiles ? filePages : pages;
  const page = selectingFiles ? filePages.resource.state === 'ready' ? filePages.resource.data : null : collapsedPage;
  const files = filePages.resource.state === 'ready' ? filePages.resource.data.items : emptyAssets;
  const shown = useMemo(() => selectingFiles
    ? orphanClass ? files.filter(item => matchesGroup(item.path, orphanClass, orphanGroups)) : files
    : collapsedShown, [selectingFiles, files, orphanClass, orphanGroups, collapsedShown]);
  const hygieneState = query.ref?.length ? meta?.hygiene.state : null;
  useLayoutEffect(() => watchSelectionScope(selection, window), [selection, generation, hygieneState]);
  useLayoutEffect(() => selection.observeRevision(revision), [selection, revision, state.working]);
  useEffect(() => { if (state.notice?.kind === 'denied') refresh(); }, [state.notice, refresh]);
  useEffect(() => { if (!state.draft) setSetDialog(null); }, [state.draft]);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const gap = 16;
  const columns = Math.max(1, Math.min(6, Math.floor((width + gap) / ((width < 480 ? 142 : 191) + gap))));
  const height = Math.max(88, ((width - (columns - 1) * gap) / columns) * 0.67);
  const rowHeight = height + 115;


  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    const adjust = () => setWidth(host.clientWidth);
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  // Planned work is a separate catalogue, with no file size/inbound sort keys. Its plates follow the files.
  const showPlans = !hasNext && page !== null;
  const plates = shown.length + (showPlans ? plans.length : 0);
  const rows = Math.ceil(plates / columns);
  const grid = useVirtualizer({ count: rows + (hasNext ? 1 : 0), getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight, overscan: 2 });
  useLayoutEffect(() => { grid.measure(); }, [grid, rowHeight]);
  const visible = grid.getVirtualItems();
  const lastRow = visible.at(-1)?.index ?? 0;
  useEffect(() => {
    if (hasNext && !loadingNext && errorNext == null && lastRow >= rows - 2) more();
  }, [hasNext, loadingNext, errorNext, lastRow, rows, more]);

  const suggestionMode = !!(query.suggested || query.suggestion);
  const suggestions = suggestionTools && <div className="gallery-suggestion-tools">{suggestionTools}</div>;

  return <div className="wall-host">
    {suggestionMode && !state.draft && suggestions}
    <div className="wall-caption">{!suggestionMode && <>
      <span className="wall-title">圖版索引</span>
      <span aria-live="polite">{page ? `${number.format(orphanClass ? shown.length : page.total)} ${query.sets && !selectingFiles ? '筆館藏' : '件媒體'}${orphanClass && hasNext ? '已載入' : ''}${plans.length ? ` · ${number.format(plans.length)} 筆待生需求` : ''}` : '正在編目…'}</span>
    </>}
      {tools}
      <button type="button" className="selection-toggle" data-selection={state.draft ? 'cancel' : 'enter'}
        aria-expanded={!!state.draft} aria-controls={state.draft ? 'gallery-selection' : undefined}
        disabled={state.working === 'submit' || (!state.draft && (!revision || !page))} title={!revision || !page ? '讀取素材與圖錄後即可選取。' : undefined}
        onClick={() => state.draft ? selection.reset() : selection.enter(revision)}>
        {state.draft ? <><X size={15} />取消選取</> : <><ListChecks size={16} />選取素材</>}</button>
    </div>
    {!suggestionMode && !state.draft && suggestions}
    <SelectionBar state={state} readonlyReason={readonlyReason} hasMedia={!!page?.total} reviewFields={reviewFields} expandedForSelection={selectingFiles}
      collect={() => void selection.collect(fileQuery, orphanClass, orphanGroups)} clear={() => selection.clear()}
      submit={() => void selection.submit(readonlyReason === null, revision)} dismiss={selection.reset}
      create={() => setSetDialog('create')} join={() => setSetDialog('join')} />
    {setDialog === 'create' && state.draft && <CreateSet count={state.draft.paths.size} nodes={nodes} maxLeaf={maxLeaf} writable={readonlyReason === null}
      onClose={() => setSetDialog(null)} onCreate={async (title, category) => {
        const snapshot = window.location.hash;
        const set = await selection.create(title, category, revision, api.createSet);
        if (set) onOpenSet(set.id, snapshot);
      }} />}
    {setDialog === 'join' && state.draft && <AddToSet count={state.draft.paths.size} writable={readonlyReason === null}
      onClose={() => setSetDialog(null)} onAdd={async id => {
        const snapshot = window.location.hash;
        const set = await selection.join(id, revision, api.patchSet);
        if (set) onOpenSet(set.id, snapshot);
      }} />}
    <div className="gallery-scroller" ref={scroller} tabIndex={0} aria-label="資產圖版，捲動以載入更多">
      {!page && (resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取資產…</Loading>)}
      {page && !plates && !hasNext && (tagClearHref
        ? <Empty title="沒有同時符合所選標籤與其他篩選的素材"><a className="gallery-empty-link" href={tagClearHref}>清除標籤篩選</a></Empty>
        : <Empty title="沒有符合條件的資產">調整上方條件，或清除篩選重新瀏覽。</Empty>)}
      <div className="plate-wall" role="list" style={{ height: grid.getTotalSize(), '--cols': columns, '--plate-gap': `${gap}px`, '--plate-height': `${height}px` } as CSSProperties}>
        {visible.map(row => <div key={row.key} className="plate-row" style={{ transform: `translateY(${row.start}px)` }} role="presentation">
          {row.index === rows ? <div className="wall-next">{errorNext != null ? <Failure error={errorNext} retry={retry} /> : <span role="status"><LoaderCircle size={16} className="spinning" /> 載入下一頁…</span>}</div> :
            Array.from({ length: Math.min(columns, plates - row.index * columns) }, (_, cell) => {
              const i = row.index * columns + cell;
              const asset = shown[i];
              if (asset?.set && query.sets && !selectingFiles) return <SetPlate key={asset.set.id} set={asset.set} cover={asset}
                href={setUrl(asset.set.id)} current={selected === asset.set.id} rememberOrigin={rememberOrigin} />;
              if (asset) return <AssetPlate key={asset.path} asset={asset} stamp={stamp} categories={categories} reviewFields={reviewFields}
                navigation={{ href: assetUrl(asset.path), current: selected === asset.path, rememberOrigin }}
                previewHref={assetUrl(asset.path, true)}
                choice={state.draft ? { picked: state.draft.paths.has(asset.path), disabled: !!state.working,
                  toggle: range => selection.toggle(shown, i, range) } : null} />;
              const plan = plans[i - shown.length];
              return <PlannedPlate key={plan.id} plan={plan} categories={categories} selecting={!!state.draft} navigation={{ rememberOrigin,
                href: plan.fulfilled ? (plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })) : planUrl(plan.id),
                current: selected === (plan.fulfilled ? plan.target_path : plan.id) }} />;
            })}
        </div>)}
      </div>
    </div>
  </div>;
}
