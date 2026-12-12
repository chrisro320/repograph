import { t } from '../../i18n';
import type { KeyboardEventHandler, MouseEvent, MouseEventHandler } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { Check, ShoppingBasket } from 'lucide-react';
import type { AssetItem, SetRef } from '@contract';
import { useRead } from '../../api/hooks';
import { StatusDot } from '../../design/ui';
import { cardContext, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { copyFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { HoverPreview, useHoverPreview } from '../../shared/HoverPreview';
import { Failure } from '../../shared/ui';
import { basketCount } from '../../shared/objectBasket';
import { SetThumb } from '../../shared/SetThumb';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { StackPlate } from './StackDrag';
import { PlateCommands } from './GalleryPlates';
import { expandedSetTarget } from './galleryContext';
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

interface PlateProps {
  set: SetRef; cover: AssetItem; href: string; memberHref: (path: string) => string; current: boolean;
  rememberOrigin: (event: { currentTarget: HTMLAnchorElement }) => void;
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
      onPointerEnter={hover.trigger} onPointerLeave={hover.leave}>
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
    {hover.preview && <HoverPreview {...hover.preview} surface={hover.surface} onPointerLeave={hover.leave} label={set.title}>
      <ExpandedSet set={set} cover={cover} origin={hover.preview.anchor} memberHref={memberHref} rememberOrigin={rememberOrigin}
        open={hover.preview.open} paused={!hoverEnabled} hold={hover.hold} openMenu={openHover} />
    </HoverPreview>}
  </StackPlate>;
}

function ExpandedSet({ set, cover, origin, memberHref, rememberOrigin, open, paused, hold, openMenu }: {
  set: SetRef; cover: AssetItem; origin: HTMLAnchorElement; memberHref: (path: string) => string;
  rememberOrigin: PlateProps['rememberOrigin']; open: boolean; paused: boolean; hold: () => (() => void) | undefined;
  openMenu: PlateProps['openHover'];
}) {
  const { resource, retry } = useRead('set', [set.id]);
  const member = useHoverPreview<HTMLSpanElement>(open && !paused, 160, true);
  const handoff = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => handoff.current?.abort(), []);
  const matching = set.matching_members ? new Set(set.matching_members) : null;
  const items = resource.state === 'ready' ? resource.data.items.filter(item => !matching || matching.has(item.path)) : [cover];
  const path = member.preview?.anchor.dataset.sharedMedia;
  const aimed = path && items.find(item => item.path === path);
  function follow(event: MouseEvent<HTMLAnchorElement>, path: string, source: HTMLAnchorElement) {
    if (!isPlainNavigationClick(event) || handoff.current) return;
    const release = hold();
    if (release) {
      const controller = new AbortController();
      handoff.current = controller;
      waitForReviewCover(origin.closest('.gallery-workspace'), event.currentTarget.hash, controller, release);
    }
    markSharedMediaOrigin(source, path, 'card', event.currentTarget.hash);
    rememberOrigin({ currentTarget: origin });
  }
  return <div className="set-hover-content" onContextMenu={event => {
    if (shouldUseNativeContextMenu(event.target)) { event.stopPropagation(); return; }
    const target = event.target instanceof Element ? event.target : null;
    const resolved = expandedSetTarget(target, items);
    if (resolved.kind === 'native') { event.stopPropagation(); return; }
    event.preventDefault();
    event.stopPropagation();
    openMenu(resolved.kind === 'member' ? resolved.item : null, { x: event.clientX, y: event.clientY, trigger: origin }, hold());
  }}>
    <header>
      <a href={origin.hash} tabIndex={-1} onClick={event => follow(event, cover.path, origin)}><strong>{set.title}</strong></a>
      <span>{t.assets.sets.count(set.matching_size ?? set.size)}</span>
      <div className="set-hover-actions"><PlateCommands name={set.title} tabIndex={-1} menu={trigger => {
        const rect = trigger.getBoundingClientRect();
        openMenu(null, { x: rect.left, y: rect.bottom, trigger: origin }, hold());
      }} /></div>
    </header>
    <div className="set-hover-scroll" data-hover-preview-scroll>
      <ul className="set-hover-members">
        {items.map(item => <li key={item.path}>
          <a href={memberHref(item.path)} tabIndex={-1} data-set-hover-member={item.path}
            data-aimed={member.preview?.open && path === item.path || undefined}
            onClick={event => follow(event, item.path, event.currentTarget)}>
            <span className="set-hover-thumb" data-shared-media={item.path} data-shared-role="card"
              onPointerMove={member.trigger} onPointerLeave={member.leave}>
              <SetThumb item={item} kind={item.kind} width={240} />
            </span>
            <span className="set-hover-name" title={item.name}>{item.name}</span>
          </a>
        </li>)}
      </ul>
      {resource.state === 'loading' && <p className="set-hover-status" role="status">{t.assets.sets.loadingMembers}</p>}
      {resource.state === 'error' && <Failure error={resource.error} retry={retry} />}
    </div>
    {open && member.preview && aimed && <HoverPreview {...member.preview} media={aimed} dock />}
  </div>;
}

function waitForReviewCover(workspace: Element | null, target: string, controller: AbortController, release: () => void) {
  const { signal } = controller;
  function finish() {
    if (signal.aborted) return;
    controller.abort();
    release();
  }
  if (!workspace) { finish(); return; }
  const observe = new MutationObserver(() => {
    if (window.location.hash !== target) return;
    const dialog = workspace.querySelector<HTMLDialogElement>('dialog[open][data-review-ready]:has(.review-workbench)');
    if (!dialog) return;
    observe.disconnect();
    const animations = dialog.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSAnimation &&
      (animation.animationName === 'workbench-backdrop-enter' || animation.animationName === 'workbench-shell-enter'));
    if (!animations.length) finish();
    else void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
  });
  observe.observe(workspace, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-review-ready'] });
  const checkRoute = () => { if (window.location.hash !== target) finish(); };
  const timer = window.setTimeout(checkRoute, 0);
  window.addEventListener('hashchange', checkRoute, { signal });
  signal.addEventListener('abort', () => {
    observe.disconnect();
    window.clearTimeout(timer);
  }, { once: true });
}
