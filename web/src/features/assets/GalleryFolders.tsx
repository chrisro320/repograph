import { Fragment, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PointerEvent } from 'react';
import { Check, ChevronRight, Folder, FolderOpen, Minus } from 'lucide-react';
import type { AssetItem, CoverPreview, TaxNode } from '@contract';
import type { AssetQuery } from '../../api';
import { assetPageSize, useAssetPage, useAssetWindow } from '../../api/hooks';
import { number, t } from '../../i18n';
import { directCategoryCount } from '../../shared/categoryPreview';
import { useHoverPreview } from '../../shared/HoverPreview';
import type { ActionLocation } from '../../shared/ObjectActions';
import { Failure } from '../../shared/ui';
import { folderKeys } from '../../shared/folderKeys';
import { ContactImage } from '../../shared/previews';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { ExpandedGroup } from './ExpandedGroup';
import type { GroupActions, GroupHover } from './ExpandedGroup';
import { categoryUrl } from './GalleryTaxonomy';
import { clearCardKeyUp, markCardKeyDown, toggleCardClick } from './gallerySelection';
import type { AssetDragPayload, DragPayload } from './taxonomyManage';

export function GalleryPath({ category, categories, params }: {
  category: string; categories: CategoryIndex; params: URLSearchParams;
}) {
  const crumbs = categories.get(category) ?? [{ id: category, label: categoryPath(categories, category) }];
  return <span className="gallery-path">
    <a href={categoryUrl(params, null)}>{t.assets.gallery.gallery2}</a>
    {crumbs.map(({ id, label }, index) => <Fragment key={id}>
      <ChevronRight size={16} aria-hidden="true" />
      {index === crumbs.length - 1 ? <span aria-current="location">{label}</span> : <a href={categoryUrl(params, id)}>{label}</a>}
    </Fragment>)}
  </span>;
}

const cutout = (cover: CoverPreview) => /\.(png|webp|avif)$/i.test(cover.path);

function leafCovers(node: TaxNode): CoverPreview[] {
  if (node.children.length) return node.children.flatMap(leafCovers);
  const image = node.cover ?? node.previews[0];
  return image ? [image] : [];
}

function folderArt(node: TaxNode) {
  const images = new Map<string, CoverPreview>();
  const leaves = node.children.flatMap(leafCovers);
  const samples = node.children.flatMap(child => child.previews);
  const subjects = leaves.filter(cutout);
  const highlights = subjects.length > 1 ? [...subjects, ...samples.filter(cutout)] : [];
  for (const image of [...highlights, node.cover, ...leaves, ...node.previews, ...samples, ...node.children.map(child => child.cover)]) {
    if (image) images.set(image.path, image);
    if (images.size === 3) break;
  }
  return [...images.values()];
}

export interface GalleryFolderList {
  nodes: readonly TaxNode[]; unsorted: number; sample?: readonly CoverPreview[]; params: URLSearchParams;
  onDropAssets?: (category: string | null, payload: AssetDragPayload) => Promise<void>; assetsLabel?: string;
}

interface FolderActions extends GroupActions {
  query: AssetQuery;
  hoverEnabled: boolean;
  openAsset: (item: AssetItem, location: ActionLocation, release?: () => void) => void;
}

interface FolderSelection {
  active: boolean;
  disabled: boolean;
  picked: (node: TaxNode) => boolean | 'mixed';
  toggle: (node: TaxNode) => void;
  toggleMember?: (item: AssetItem, items: readonly AssetItem[], range: boolean) => void;
  dragMember?: (event: PointerEvent<HTMLElement>, item: AssetItem, items: readonly AssetItem[]) => void;
  marquee?: {
    subscribe: (listener: () => void) => () => void;
    snapshot: () => number;
    picked: (rect: DOMRect, previous: boolean | 'mixed') => boolean | 'mixed';
  };
}

const noMarquee = { subscribe: () => () => {}, snapshot: () => 0 };

export function GalleryFolders({ nodes, unsorted, sample, params, drag, onDropAssets, assetsLabel, selection, ...actions }:
  GalleryFolderList & FolderActions & { drag: DragPayload | null; selection?: FolderSelection }) {
  const root = useRef<HTMLElement>(null);
  const cardLinks = useRef(new Map<string, HTMLAnchorElement>());
  const preview = selection?.marquee ?? noMarquee;
  useSyncExternalStore(preview.subscribe, preview.snapshot, preview.snapshot);
  const hover = useHoverPreview<HTMLAnchorElement>(actions.hoverEnabled && !drag);
  const entries: readonly TaxNode[] = unsorted > 0 ? [...nodes, {
    id: UNCATEGORIZED, label: t.assets.shared.unsorted, count: unsorted, children: [], note: '',
    suggested: 0, oversized: false, cover: null, previews: sample?.slice(0, 4) ?? [],
  }] : nodes;
  const active = hover.preview && entries.find(node => node.id === hover.preview?.anchor.dataset.folderId);
  const moving = drag?.kind === 'assets' && onDropAssets ? drag : null;
  usePointerDrop(root, id => {
    if (moving) void onDropAssets?.(id === UNCATEGORIZED ? null : id, moving);
  });
  function card(node: TaxNode) {
    const { id, label, count } = node;
    const Icon = id === UNCATEGORIZED ? FolderOpen : Folder;
    const covers = folderArt(node);
    const expandable = count > 0 || node.children.length > 0;
    const prior = selection?.picked(node) ?? false;
    const link = cardLinks.current.get(id);
    const picked = link && selection?.marquee ? selection.marquee.picked(link.getBoundingClientRect(), prior) : prior;
    return <div key={id} className="gallery-folder-card">
      <a className="gallery-folder" data-folder-id={id} href={categoryUrl(params, id)} draggable={false}
        ref={element => { if (element) cardLinks.current.set(id, element); else cardLinks.current.delete(id); }}
        aria-label={`${label} · ${t.assets.gallery.folderTotalAccessible(count)}`} data-pointer-drop={moving ? id : undefined}
        onClick={event => { if (selection) toggleCardClick(event, selection.active, selection.disabled || !count, () => selection.toggle(node)); }}
        onAuxClick={event => { if (selection?.active) event.preventDefault(); }}
        onPointerEnter={expandable ? hover.trigger : undefined} onPointerLeave={hover.leave}
        onFocus={expandable ? hover.focus : undefined} onBlur={hover.leave} onKeyUp={clearCardKeyUp}
        onKeyDown={event => {
          markCardKeyDown(event);
          if (event.key === ' ' && selection?.active) {
            event.preventDefault();
            if (!selection.disabled && count && !event.repeat) selection.toggle(node);
            return;
          }
          if (!selection || selection.disabled || !count || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
            event.key.toLowerCase() !== 'x') return;
          event.preventDefault();
          selection.toggle(node);
        }}>
        <span className="gallery-folder-art" data-covers={covers.length} aria-hidden="true">
          {covers.length ? covers.map((image, index) => <span className="gallery-folder-image" data-fit={cutout(image) || undefined} key={image.path}>
            <ContactImage path={image.path} kind="image" mtime={image.mtime} w={index === 0 || covers.length === 2 ? 320 : 160} />
          </span>) : <Icon size={32} strokeWidth={1.5} />}
        </span>
        <span className="gallery-folder-info">
          <span className="gallery-folder-name">{label}</span>
          <span className="gallery-folder-count">{number.format(count)}</span>
        </span>
        {moving && <span className="category-drop-label" data-pointer-feedback>{pointerDropLabel({ action: 'rehome', target: label, count: moving.count })}</span>}
      </a>
      {selection && count > 0 && <button type="button" className="plate-select" role="checkbox" aria-checked={picked}
        aria-label={t.assets.sets.selectNamed(label)} data-folder-select={id} data-active={selection.active || undefined}
        disabled={selection.disabled} onClick={() => selection.toggle(node)}>
        <span className="plate-check" aria-hidden="true">{picked === 'mixed' ? <Minus size={14} strokeWidth={2.5} /> : <Check size={14} strokeWidth={2.5} />}</span>
      </button>}
    </div>;
  }
  return <>
    <nav className="gallery-folders" aria-label={t.assets.gallery.folders} ref={root} data-pointer-zone="">
      <h2>{t.assets.gallery.folders} <span>{number.format(entries.length)}</span></h2>
      <div className="gallery-folder-grid" onKeyDown={folderKeys}>{entries.map(card)}</div>
      {active && <ExpandedFolder key={active.id} node={active} params={params} hover={hover} selection={selection} {...actions} />}
    </nav>
    {assetsLabel && <h2>{assetsLabel}</h2>}
  </>;
}

function ExpandedFolder({ node, params, query, hover, hoverEnabled, memberHref, rememberOrigin, openAsset, selection }:
  FolderActions & { node: TaxNode; params: URLSearchParams; hover: GroupHover; selection?: FolderSelection }) {
  const folders = useMemo(() => node.children.map(child => ({
    id: child.id, label: child.label, count: child.count, href: categoryUrl(params, child.id), cover: folderArt(child)[0],
  })), [node.children, params]);
  const direct = directCategoryCount(node) > 0;
  const request = useMemo(() => ({ ...query, category: [node.id], descendants: false, sets: undefined, limit: assetPageSize }), [node.id, query]);
  const { resource, retry } = useAssetPage(direct ? request : null);
  const first = resource.state === 'ready' ? resource.data : null;
  const [offsets, setOffsets] = useState<number[]>([]);
  const pages = useAssetWindow(request, first, offsets);
  const items = [...(first?.items ?? []), ...offsets.flatMap(offset => pages.items(offset) ?? [])];
  const next = items.length;
  const pending = offsets.includes(next);
  const error = pending && pages.error(next);
  return <ExpandedGroup hover={hover} title={node.label} count={node.count} folders={folders} items={items}
    selection={selection ? {
      active: selection.active, picked: selection.picked(node), disabled: selection.disabled,
      toggle: () => { if (node.count) selection.toggle(node); },
      toggleMember: (item, members, range) => selection.toggleMember?.(item, members, range),
      dragMember: selection.dragMember,
      toggleFolder: id => { const child = node.children.find(entry => entry.id === id); if (child?.count) selection.toggle(child); },
    } : undefined}
    ready={!direct || resource.state === 'error' || !!first && (folders.length > 0 || first.total > 0)}
    memberHref={memberHref} rememberOrigin={rememberOrigin} paused={!hoverEnabled}
    openMenu={(item, location, release) => { if (item) openAsset(item, location, release); }}
    onScroll={({ currentTarget }) => {
      if (first && next < first.total && !pending && currentTarget.scrollHeight - currentTarget.scrollTop <= currentTarget.clientHeight * 2) {
        setOffsets([...offsets, next]);
      }
    }}>
    {direct && resource.state === 'error' && <Failure error={resource.error} retry={retry} />}
    {error ? <Failure error={error} retry={() => pages.retry(next)} /> :
      pending && <p className="set-hover-status" role="status">{t.assets.sets.loadingMembers}</p>}
  </ExpandedGroup>;
}
