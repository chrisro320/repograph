import { useId } from 'react';
import type { DragEventHandler, KeyboardEventHandler, MouseEventHandler } from 'react';
import { AudioLines, Box, Check, Expand, FileImage, FilePlus2, Film, Layers3, Link2, Lock } from 'lucide-react';
import type { AssetItem, EffectiveStatus, PlannedItem, ReviewField } from '@contract';
import { Stamp } from '../../design/ui';
import { bytes, changedContentLabel } from '../../shared/format';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { kindOptions, statusOptions } from './galleryQuery';

export interface CardStamp { path: string; revision: string; status: EffectiveStatus }
interface Navigation { href: string; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement> }
interface Choice { picked: boolean; disabled: boolean; toggle: (range: boolean) => void }
export interface PlateDrag { onStart: DragEventHandler<HTMLElement>; onEnd: () => void; dragging?: boolean }
function CategoryBadge({ categories, category, suggested, unknown }: {
  categories: CategoryIndex; category: string | null | undefined; suggested?: boolean; unknown?: boolean;
}) {
  const path = category === undefined ? '待確認建議' : categoryPath(categories, category);
  const leaf = category ? categories.get(category)?.at(-1)?.label ?? path : path;
  const prefix = suggested && category ? '建議：' : '';
  const full = `${prefix}${path}${unknown ? '（已不在目前的類別樹）' : ''}`;
  return <span className={`plate-category${suggested ? ' plate-suggested' : ''}`} title={full}>
    <span aria-hidden="true">{unknown ? '⚠ ' : ''}{prefix}{leaf}</span><span className="visually-hidden">{full}</span>
  </span>;
}

export function AssetPlate({ asset, stamp, navigation, previewHref, choice, categories, reviewFields, drag, onContextMenu, onContextKeyDown }: {
  asset: AssetItem; stamp: CardStamp | null; navigation: Navigation; previewHref: string; choice: Choice | null; categories: CategoryIndex; reviewFields: ReviewField[]; drag?: PlateDrag;
  onContextMenu?: MouseEventHandler<HTMLElement>; onContextKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  const id = useId();
  const reason = asset.protect.length ? `受保護：${protectionText(asset.protect, reviewFields)}` : null;
  const classification = `${id}-classification`;
  const description = reason ? `${id} ${classification}` : classification;
  const proposed = asset.suggestion?.category;
  const showProposal = !!asset.suggestion && (!proposed || proposed !== asset.category);
  const rule = asset.category_source === 'rule';
  const body = <>
    <span className={`plate-image${asset.kind === 'image' ? ' plate-still' : ''}`}>
      {asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} />
        : asset.kind === 'model' ? <ModelThumbnail path={asset.path} mtime={asset.mtime} size={asset.size}
          fallback={<span className="media-token"><Box size={35} strokeWidth={1.3} aria-hidden="true" /><span>{kindOptions.model}</span></span>} />
          : <span className="media-token"><AudioLines size={35} strokeWidth={1.3} aria-hidden="true" /><span>{kindOptions.audio}</span></span>}
      {asset.kind === 'video' && <span className="plate-film"><Film size={15} />影片</span>}
      {reason && <span className="plate-lock" data-selection="lock" role="img" aria-label={reason} title={reason}><Lock size={13} aria-hidden="true" /></span>}
      {choice && <span className="plate-check" aria-hidden="true">{choice.picked && <Check size={13} strokeWidth={3} />}</span>}
      {stamp?.path === asset.path && stamp.status === asset.status && <Stamp key={stamp.revision} label={statusOptions[asset.status]} positive={asset.status === 'approved'} />}
    </span>
    {reason && <span id={id} className="plate-lock-note">{reason}</span>}
    <span className="plate-name" title={asset.path}>{asset.name}</span>
    {/* While selecting, why a plate cannot enter the basket replaces its details line (same height, no hover needed). */}
    {choice && reason ? <span className="plate-details plate-protected" title={reason}>{reason}</span>
      : <span className="plate-details"><span className={`plate-status status-${asset.status}`}><i />{asset.content_changed ? changedContentLabel : statusOptions[asset.status]}</span><span>{asset.ext.toUpperCase()} · {bytes(asset.size)}</span>
        {asset.dup_group ? <Layers3 size={13} aria-label="重複素材" /> : asset.inbound > 0 ? <Link2 size={13} aria-label={`${asset.inbound} 筆引用`} /> : null}</span>}
    <span className="plate-classification" id={classification}>
      {(asset.category !== null || !showProposal) && <span className="plate-category-row">
        <CategoryBadge categories={categories} category={asset.category} unknown={asset.category_unknown} />
        {rule && <span className="plate-category-source">依規則判定</span>}
      </span>}
      {(showProposal || asset.suggestion?.needs_vision) && <span className="plate-category-row">
        {showProposal && <CategoryBadge categories={categories} category={proposed ?? undefined} suggested />}
        {asset.suggestion?.needs_vision && <span className="plate-vision">需看圖</span>}
      </span>}
    </span>
  </>;
  return <article role="listitem" className={`plate${drag?.dragging ? ' is-dragging' : ''}`}>
    {choice ? <button type="button" className="plate-link" data-plate-path={asset.path} data-select-path={asset.path} aria-pressed={choice.picked} aria-label={`選取 ${asset.path}`}
      aria-describedby={description} disabled={choice.disabled} draggable={!!drag && !choice.disabled}
      onDragStart={drag?.onStart} onDragEnd={drag?.onEnd} onContextMenu={onContextMenu}
      onClick={event => choice.toggle(event.shiftKey)} onKeyDown={event => {
        onContextKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (!event.repeat) choice.toggle(true);
        }
      }}>{body}</button> : <a className="plate-link" data-plate-path={asset.path} href={navigation.href} onClick={navigation.rememberOrigin} aria-current={navigation.current ? 'true' : undefined}
        draggable={!!drag} onDragStart={drag?.onStart} onDragEnd={drag?.onEnd} onContextMenu={onContextMenu} onKeyDown={onContextKeyDown}
        aria-label={`審閱 ${asset.name}`} aria-describedby={description}>{body}</a>}
    {!choice && <a className="plate-expand icon-button" href={previewHref} onClick={navigation.rememberOrigin}
      title="放大預覽" aria-label={`放大預覽 ${asset.name}`}><Expand size={15} aria-hidden="true" /></a>}
  </article>;
}

export function PlannedPlate({ plan, navigation, selecting, categories }: { plan: PlannedItem; navigation: Navigation; selecting: boolean; categories: CategoryIndex }) {
  const body = <><span className="plate-image planned-image"><FilePlus2 size={27} strokeWidth={1.3} /><b>待生</b><code>{plan.id}</code></span>
    <span className="plate-name" title={plan.title}>{plan.title}</span>
    <span className="plate-details"><span>{selecting ? '需求單不列入選取' : plan.fulfilled ? '已產出檔案' : '尚未產出'}</span><FileImage size={13} aria-hidden="true" /></span>
    <span className="plate-classification"><CategoryBadge categories={categories} category={plan.category} /></span></>;
  return <article role="listitem" className="plate planned-plate">
    {selecting ? <button type="button" className="plate-link" disabled aria-label={`待生需求「${plan.title}」不列入選取`}>{body}</button>
      : <a className="plate-link" href={navigation.href} onClick={navigation.rememberOrigin} aria-current={navigation.current ? 'true' : undefined}>{body}</a>}
  </article>;
}
