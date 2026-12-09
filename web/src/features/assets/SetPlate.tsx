import type { KeyboardEventHandler, MouseEventHandler } from 'react';
import { Check, Eye, ShoppingBasket } from 'lucide-react';
import type { AssetItem, SetRef } from '@contract';
import { useRead } from '../../api/hooks';
import { StatusDot } from '../../design/ui';
import { number } from '../../shared/format';
import { cardContext } from '../../shared/contextMenu';
import { basketCount } from '../../shared/objectBasket';
import { SetThumb } from '../../shared/SetThumb';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { StackPlate } from './StackDrag';
import { PlateCommands } from './GalleryPlates';
import type { PlateDrag } from './GalleryPlates';
import type { ActionLocation } from '../../shared/ObjectActions';

export function SetMemberCard({ item, caption, href, picked, selecting, disabled, toggle, preview, onFollow, open }: {
  item: AssetItem; caption: string; href: string; picked: boolean; selecting: boolean; disabled: boolean; toggle: (range: boolean) => void; preview: () => void;
  onFollow: MouseEventHandler<HTMLAnchorElement>; open: (location: ActionLocation) => void;
}) {
  const inBasket = item.cleanup === 'to_clean';
  const name = inBasket ? `${item.name}，已在清理籃` : item.name;
  const context = cardContext((x, y, trigger) => open({ x, y, trigger }), !disabled && !selecting ? trigger => open({ x: 0, y: 0, trigger, move: true }) : undefined);
  return <li className="set-member" data-flip={item.path} data-picked={picked || undefined}>
    <a href={selecting ? undefined : href} role={selecting ? 'button' : undefined} tabIndex={selecting ? 0 : undefined}
      aria-pressed={selecting ? picked : undefined} aria-disabled={selecting && disabled || undefined} title={item.name}
      aria-label={`${selecting ? '選取' : '審閱'} ${name}`}
      onClick={selecting ? event => { if (!disabled) toggle(event.shiftKey); } : onFollow}
      onContextMenu={context.onContextMenu} onKeyDown={event => {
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
        {inBasket && <span className="set-member-basket">已在清理籃</span>}
      </span>
      <span className="set-member-name">{caption}</span><span className="member-fullname" aria-hidden="true">{item.name}</span>
    </a>
    <button type="button" className="plate-check set-member-check" role="checkbox" aria-checked={picked}
      aria-label={`選取 ${name}`} disabled={disabled} onClick={event => toggle(event.shiftKey)} onKeyDown={event => {
        if (!event.shiftKey || (event.key !== ' ' && event.key !== 'Enter')) return;
        event.preventDefault();
        if (!event.repeat) toggle(true);
      }}><Check size={16} strokeWidth={2.5} aria-hidden="true" /></button>
    {!selecting && <div className="plate-actions"><PlateCommands name={item.name} menu={trigger => {
      const rect = trigger.getBoundingClientRect(); open({ x: rect.left, y: rect.bottom, trigger });
    }} /></div>}
  </li>;
}

interface PlateProps {
  set: SetRef; cover: AssetItem; href: string; previewHref: string; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement>;
  drag?: PlateDrag; tabbable?: boolean;
  menu: (trigger: HTMLElement) => void;
  onContextMenu?: MouseEventHandler<HTMLElement>; onContextKeyDown?: KeyboardEventHandler<HTMLElement>;
}

export function SetPlate(props: PlateProps) {
  return props.set.previews.length ? <ResolvedSetPlate {...props} /> : <SetPlateFace {...props} previews={[]} count={1} basket={Number(props.cover.cleanup === 'to_clean')} />;
}

function ResolvedSetPlate(props: PlateProps) {
  const { set } = props;
  const { resource } = useRead('set', [set.id]);
  const items = resource.state === 'ready' ? resource.data.items : null;
  const paths = set.previews.slice(0, 2);
  return <SetPlateFace {...props} basket={items ? basketCount(items) : null} previews={paths.map(path => items?.find(item => item.path === path))}
    count={items?.length ?? (set.previews.length < 3 ? 1 + set.previews.length : null)} />;
}

function SetPlateFace({ set, cover, href, previewHref, current, rememberOrigin, drag, tabbable, menu, onContextMenu, onContextKeyDown, previews, count, basket }:
  PlateProps & { previews: (AssetItem | undefined)[]; count: number | null; basket: number | null }) {
  const proposed = set.state === 'proposed';
  const statusLabel = proposed ? '待核准素材組' : '已核准素材組';
  const countText = `${number.format(count ?? set.size)} 件${count !== null && count < set.size ? '可閱' : ''}`;
  const tab = tabbable === false ? -1 : undefined;
  return <StackPlate card={{ set: set.id, size: set.size, title: set.title }} className={`atlas-card plate set-plate${drag?.dragging ? ' is-dragging' : ''}`}>
    <a className="plate-link" tabIndex={tab} data-set-plate={set.id} href={href} aria-current={current ? 'true' : undefined} onClick={rememberOrigin}
      aria-label={`${set.title}，${statusLabel}，${countText}${basket ? `，清理籃 ${number.format(basket)} 件` : ''}`}
      data-pointer-source={!!drag || undefined} onPointerDown={drag?.start} onContextMenu={onContextMenu} onKeyDown={onContextKeyDown}>
      <span className="plate-image set-mosaic" data-thumbs={1 + previews.length} data-shared-media={cover.path} data-shared-role="card">
        <SetThumb item={cover} kind={cover.kind} width={320} eager />
        {previews.map((item, i) => <SetThumb key={set.previews[i]} item={item} kind={item?.kind ?? 'image'} eager />)}
        {!!basket && <span className="set-plate-basket"><ShoppingBasket size={14} aria-hidden="true" />清理籃 {number.format(basket)} 件</span>}
      </span>
      <span className="plate-caption"><span className="plate-name" title={set.title}>{set.title}</span>
        <small className="set-plate-count">{proposed ? statusLabel : '素材組'} · {countText}</small>
        <StatusDot quiet label={statusLabel} tone={proposed ? 'warm' : 'good'} /></span>
    </a>
    <div className="plate-actions"><a href={previewHref} onClick={event => {
      if (isPlainNavigationClick(event)) {
        markSharedMediaOrigin(event.currentTarget.closest('.plate')?.querySelector('[data-shared-media]') ?? null, cover.path, 'card', event.currentTarget.hash);
        rememberOrigin(event);
      }
    }} title="快看" aria-label={`快看 ${set.title}`} tabIndex={tab}><Eye size={16} /></a>
      <PlateCommands name={set.title} menu={menu} tabIndex={tab} /></div>
  </StackPlate>;
}
