import { t } from '../../i18n';
import type { KeyboardEventHandler, MouseEventHandler } from 'react';
import { Check, ShoppingBasket } from 'lucide-react';
import type { AssetItem, SetRef } from '@contract';
import { useRead } from '../../api/hooks';
import { StatusDot } from '../../design/ui';
import { cardContext, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { copyFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { useHoverPreview } from '../../shared/HoverPreview';
import { Failure } from '../../shared/ui';
import { basketCount } from '../../shared/objectBasket';
import { SetThumb } from '../../shared/SetThumb';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { StackPlate } from './StackDrag';
import { PlateCommands } from './GalleryPlates';
import { ExpandedGroup } from './ExpandedGroup';
import type { GroupActions, GroupHover } from './ExpandedGroup';
import type { PlateDrag } from './GalleryPlates';
import type { ActionLocation } from '../../shared/ObjectActions';

export function SetMemberCard({ item, caption, href, picked, selecting, disabled, toggle, preview, onFollow, open }: {
  item: AssetItem; caption: string; href: string; picked: boolean; selecting: boolean; disabled: boolean; toggle: (range: boolean) => void; preview: () => void;
  onFollow: MouseEventHandler<HTMLAnchorElement>; open: (location: ActionLocation) => void;
}) {
  const inBasket = item.cleanup === 'to_clean';
  const name = inBasket ? t.assets.sets.inBasket(item.name) : item.name;
  const context = cardContext((x, y, trigger) => open({ x, y, trigger }), !disabled && !selecting ? trigger => open({ x: 0, y: 0, trigger, move: true }) : undefined);
  return <li className="set-member" data-flip={item.path} data-picked={picked || undefined} onContextMenu={event => {
    if (shouldUseNativeContextMenu(event.target)) return;
    const trigger = event.currentTarget.querySelector<HTMLElement>('a');
    if (!trigger) return;
    event.preventDefault();
    open({ x: event.clientX, y: event.clientY, trigger });
  }}>
    <a href={selecting ? undefined : href} role={selecting ? 'button' : undefined} tabIndex={selecting ? 0 : undefined}
      aria-pressed={selecting ? picked : undefined} aria-disabled={selecting && disabled || undefined} title={item.name}
      aria-label={t.assets.sets.selectOrReview(selecting, name)}
      onClick={selecting ? event => { if (!disabled) toggle(event.shiftKey); } : onFollow}
      onKeyDown={event => {
        if (!selecting && isFileCopyShortcut(event.nativeEvent)) {
          event.preventDefault(); void copyFiles([item.path]); return;
        }
        context.onContextKeyDown(event);
        if (event.defaultPrevented) return;
        if (event.key !== ' ' && (!selecting || event.key !== 'Enter')) return;
        event.preventDefault();
        if (!disabled && !event.repeat) {
          if (selecting || event.shiftKey) toggle(event.shiftKey);
          else {
            markSharedMediaOrigin(event.currentTarget.querySelector('[data-shared-media]'), item.path, 'drawer');
            preview();
          }
        }
      }}>
      <span className="set-member-preview" data-shared-media={item.path} data-shared-role="drawer">
        <SetThumb item={item} kind={item.kind} />
        {inBasket && <span className="set-member-basket">{t.assets.sets.alreadyInTheCleanupBasket}</span>}
      </span>
      <span className="set-member-name">{caption}</span><span className="member-fullname" aria-hidden="true">{item.name}</span>
    </a>
    <button type="button" className="plate-check set-member-check" role="checkbox" aria-checked={picked}
      aria-label={t.assets.sets.selectNamed(name)} disabled={disabled} onClick={event => toggle(event.shiftKey)} onKeyDown={event => {
        if (!event.shiftKey || (event.key !== ' ' && event.key !== 'Enter')) return;
        event.preventDefault();
        if (!event.repeat) toggle(true);
      }}><Check size={16} strokeWidth={2.5} aria-hidden="true" /></button>
    {!selecting && <div className="plate-actions"><PlateCommands name={item.name} menu={trigger => {
      const rect = trigger.getBoundingClientRect(); open({ x: rect.left, y: rect.bottom, trigger });
    }} /></div>}
  </li>;
}

interface PlateProps extends GroupActions {
  set: SetRef; cover: AssetItem; href: string; current: boolean;
  drag?: PlateDrag; tabbable?: boolean; hoverEnabled?: boolean;
  menu: (trigger: HTMLElement) => void;
  openHover: (item: AssetItem | null, location: ActionLocation, release?: () => void) => void;
  onContextMenu?: MouseEventHandler<HTMLElement>; onContextKeyDown?: KeyboardEventHandler<HTMLElement>;
}

export function SetPlate(props: PlateProps) {
  return props.set.previews.length ? <ResolvedSetPlate {...props} /> : <SetPlateFace {...props} previews={[]} count={1} basket={Number(props.cover.cleanup === 'to_clean')} />;
}

function ResolvedSetPlate(props: PlateProps) {
  const { set } = props;
  const { resource } = useRead('set', [set.id]);
  const items = resource.state === 'ready' ? resource.data.items : null;
  const matching = set.matching_members ? new Set(set.matching_members) : null;
  const paths = set.previews.slice(0, 2);
  return <SetPlateFace {...props} basket={items ? basketCount(matching ? items.filter(item => matching.has(item.path)) : items) : null} previews={paths.map(path => items?.find(item => item.path === path))}
    count={set.matching_size ?? items?.length ?? (set.previews.length < 3 ? 1 + set.previews.length : null)} />;
}

function SetPlateFace({ set, cover, href, memberHref, current, rememberOrigin, drag, tabbable, hoverEnabled = true, menu, openHover, onContextMenu, onContextKeyDown, previews, count, basket }:
  PlateProps & { previews: (AssetItem | undefined)[]; count: number | null; basket: number | null }) {
  const proposed = set.state === 'proposed';
  const statusLabel = proposed ? t.assets.sets.assetSetPendingApproval : t.assets.sets.approvedAssetSet;
  const countText = t.assets.sets.availableCount(count ?? set.size, count !== null && count < set.size);
  const tab = tabbable === false ? -1 : undefined;
  const hover = useHoverPreview<HTMLAnchorElement>(hoverEnabled && !drag?.dragging);
  return <StackPlate card={{ set: set.id, size: set.size, title: set.title }} className={`atlas-card plate set-plate${drag?.dragging ? ' is-dragging' : ''}`}>
    <a className="plate-link" tabIndex={tab} data-set-plate={set.id} href={href} aria-current={current ? 'true' : undefined} onClick={event => {
      if (!isPlainNavigationClick(event)) return;
      markSharedMediaOrigin(event.currentTarget, cover.path, 'card', event.currentTarget.hash);
      rememberOrigin(event);
    }}
      aria-label={t.assets.sets.accessibleSummary(set.title, statusLabel, countText, basket ?? 0)}
      data-pointer-source={!!drag || undefined} onPointerDown={drag?.start} onContextMenu={onContextMenu} onKeyDown={onContextKeyDown}
      onPointerEnter={hover.trigger} onPointerLeave={hover.leave} onFocus={hover.focus} onBlur={hover.leave}>
      <span className="plate-image set-mosaic" data-thumbs={1 + previews.length} data-shared-media={cover.path} data-shared-role="card">
        <SetThumb item={cover} kind={cover.kind} width={320} eager />
        {previews.map((item, i) => <SetThumb key={set.previews[i]} item={item} kind={item?.kind ?? 'image'} eager />)}
        {!!basket && <span className="set-plate-basket"><ShoppingBasket size={14} aria-hidden="true" />{t.assets.sets.basketCount(basket)}</span>}
      </span>
      <span className="plate-caption"><span className="plate-name" title={set.title}>{set.title}</span>
        <small className="set-plate-count">{proposed ? statusLabel : t.assets.shared.assetSet} · {countText}</small>
        <StatusDot quiet label={statusLabel} tone={proposed ? 'warm' : 'good'} /></span>
    </a>
    <div className="plate-actions"><PlateCommands name={set.title} menu={menu} tabIndex={tab} /></div>
    {hover.preview && <ExpandedSet set={set} cover={cover} hover={hover} memberHref={memberHref} rememberOrigin={rememberOrigin}
      paused={!hoverEnabled} openHover={openHover} />}
  </StackPlate>;
}

function ExpandedSet({ set, cover, hover, memberHref, rememberOrigin, paused, openHover }:
  Pick<PlateProps, 'set' | 'cover' | 'memberHref' | 'rememberOrigin' | 'openHover'> & { hover: GroupHover; paused: boolean }) {
  const { resource, retry } = useRead('set', [set.id]);
  const matching = set.matching_members ? new Set(set.matching_members) : null;
  const items = resource.state === 'ready' ? resource.data.items.filter(item => !matching || matching.has(item.path)) : [cover];
  return <ExpandedGroup hover={hover} title={set.title} count={set.matching_size ?? set.size} cover={cover} items={items}
    memberHref={memberHref} rememberOrigin={rememberOrigin} paused={paused} openMenu={openHover}>
    {resource.state === 'loading' && <p className="set-hover-status" role="status">{t.assets.sets.loadingMembers}</p>}
    {resource.state === 'error' && <Failure error={resource.error} retry={retry} />}
  </ExpandedGroup>;
}
