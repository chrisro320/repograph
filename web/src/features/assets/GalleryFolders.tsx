import { Fragment, useRef } from 'react';
import { ChevronRight, Folder, FolderOpen } from 'lucide-react';
import type { AssetItem, TaxNode } from '@contract';
import { number, t } from '../../i18n';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import { folderKeys } from '../../shared/folderKeys';
import { ContactImage } from '../../shared/previews';
import { pointerDropLabel, usePointerDrop } from '../../shared/pointerDrag';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { categoryUrl } from './GalleryTaxonomy';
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

export function GalleryFolders({ nodes, unsorted, sample, params, drag, onDropAssets, assetsLabel }: {
  nodes: readonly TaxNode[]; unsorted: number; sample?: readonly AssetItem[]; params: URLSearchParams; drag: DragPayload | null;
  onDropAssets?: (category: string | null, payload: AssetDragPayload) => Promise<void>; assetsLabel?: string;
}) {
  const root = useRef<HTMLElement>(null);
  const preview = useCategoryPreview(!!drag);
  const moving = drag?.kind === 'assets' && onDropAssets ? drag : null;
  usePointerDrop(root, id => {
    if (moving) void onDropAssets?.(id === UNCATEGORIZED ? null : id, moving);
  });
  function card(node: TaxNode) {
    const { id, label, count } = node;
    const Icon = id === UNCATEGORIZED ? FolderOpen : Folder;
    const covers: TaxNode['previews'] = [];
    for (const image of [node.cover, ...node.previews, ...node.children.map(child => child.cover)]) {
      if (image && !covers.some(cover => cover.path === image.path)) covers.push(image);
      if (covers.length === 3) break;
    }
    return <a key={id} className="gallery-folder" href={categoryUrl(params, id)} draggable={false}
      aria-label={`${label} · ${t.assets.gallery.folderTotalAccessible(count)}`} data-pointer-drop={moving ? id : undefined}
      onPointerEnter={event => preview.enter({ node, anchor: event.currentTarget }, event)}
      onPointerLeave={event => preview.leave(event.currentTarget)}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) preview.enter({ node, anchor: event.currentTarget }); }}
      onBlur={event => preview.leave(event.currentTarget)} onClick={preview.dismiss}>
      <span className="gallery-folder-art" data-covers={covers.length} aria-hidden="true">
        {covers.length ? covers.map(image => <span className="gallery-folder-image" key={image.path}>
          <ContactImage path={image.path} kind="image" mtime={image.mtime} w={320} />
        </span>) : <Icon size={32} strokeWidth={1.5} />}
      </span>
      <span className="gallery-folder-info">
        <span className="gallery-folder-name">{label}</span>
        <span className="gallery-folder-count">{t.assets.gallery.folderTotal(count)}</span>
      </span>
      {moving && <span className="category-drop-label" data-pointer-feedback>{pointerDropLabel({ action: 'rehome', target: label, count: moving.count })}</span>}
    </a>;
  }
  return <>
    <nav className="gallery-folders" aria-label={t.assets.gallery.folders} ref={root} data-pointer-zone=""
      onFocus={event => { if (event.target.closest('[data-category-preview]')) preview.keepOpen(); }}
      onBlur={event => { if (event.target.closest('[data-category-preview]')) preview.scheduleClose(); }}>
      <h2>{t.assets.gallery.folders} <span>{number.format(nodes.length + Number(unsorted > 0))}</span></h2>
      <div className="gallery-folder-grid" onKeyDown={folderKeys}>
        {nodes.map(card)}
        {unsorted > 0 && card({ id: UNCATEGORIZED, label: t.assets.shared.unsorted, count: unsorted,
          children: [], note: '', suggested: 0, oversized: false, cover: null,
          previews: sample?.filter(item => item.category === null && item.kind === 'image').slice(0, 4) ?? [],
        })}
      </div>
      <CategoryPreviewPopover controller={preview} onSelect={entry => { window.location.hash = categoryUrl(params, entry.id); }} />
    </nav>
    {assetsLabel && <h2>{assetsLabel}</h2>}
  </>;
}
