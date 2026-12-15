import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode, UIEventHandler } from 'react';
import { Check, Folder, Minus } from 'lucide-react';
import type { AssetItem, CoverPreview } from '@contract';
import { number, t } from '../../i18n';
import { shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { HoverPreview, useHoverPreview } from '../../shared/HoverPreview';
import type { ActionLocation } from '../../shared/ObjectActions';
import { SetThumb } from '../../shared/SetThumb';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { PlateCommands } from './GalleryPlates';
import { expandedSetTarget } from './galleryContext';
import { clearCardKeyUp, markCardKeyDown, toggleCardClick } from './gallerySelection';

type FolderEntry = { id: string; href: string; label: string; count: number; cover?: CoverPreview };

export interface GroupActions {
  memberHref: (path: string) => string;
  rememberOrigin: (event: { currentTarget: HTMLAnchorElement }) => void;
}

export type GroupHover = ReturnType<typeof useHoverPreview<HTMLAnchorElement>>;
export interface GroupSelection {
  active: boolean;
  picked: boolean | 'mixed';
  disabled: boolean;
  toggle: () => void;
  toggleMember: (item: AssetItem, items: readonly AssetItem[], range: boolean) => void;
  paths?: ReadonlySet<string>;
  dragMember?: (event: PointerEvent<HTMLElement>, item: AssetItem, items: readonly AssetItem[]) => void;
  toggleFolder?: (id: string) => void;
}

export function ExpandedGroup({ hover, title, heading, count, cover, folders = [], items, allItems = items, memberHref, rememberOrigin, paused, openMenu, onScroll, children, ready = true, selection }: GroupActions & {
  hover: GroupHover; title: string; heading?: ReactNode; count: number; cover?: AssetItem; folders?: FolderEntry[]; items: AssetItem[]; allItems?: readonly AssetItem[]; paused: boolean;
  selection?: GroupSelection;
  openMenu: (item: AssetItem | null, location: ActionLocation, release?: () => void) => void;
  onScroll?: UIEventHandler<HTMLDivElement>; children?: ReactNode; ready?: boolean;
}) {
  const { preview, hold } = hover;
  const member = useHoverPreview<HTMLSpanElement>(!!preview?.open && !paused, 160, true);
  const handoff = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => handoff.current?.abort(), []);
  if (!preview) return null;
  const { anchor: origin, open } = preview;
  const path = member.preview?.anchor.dataset.sharedMedia;
  const folderCover = path && folders.find(folder => folder.cover?.path === path)?.cover;
  const aimed = folderCover ? { ...folderCover, kind: 'image' as const } : path && items.find(item => item.path === path);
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
  function selectionKey(event: KeyboardEvent<HTMLAnchorElement>, toggle: (range: boolean) => void) {
    markCardKeyDown(event);
    if (event.key !== ' ' || !selection?.active) return;
    event.preventDefault();
    if (!event.repeat && !selection.disabled) toggle(event.shiftKey);
  }
  function thumbnail(item: Pick<AssetItem, 'path' | 'kind' | 'mtime' | 'size'>) {
    return <span className="set-hover-thumb" data-shared-media={item.path} data-shared-role="card"
      onPointerMove={member.trigger} onPointerLeave={member.leave}>
      <SetThumb item={item} kind={item.kind} width={240} />
    </span>;
  }
  return <HoverPreview anchor={origin} open={open && ready} surface={hover.surface} onPointerLeave={hover.leave}
    onClosed={open ? undefined : hover.closed} label={title}>
    <div className="set-hover-content" onContextMenu={event => {
      event.stopPropagation();
      if (shouldUseNativeContextMenu(event.target)) return;
      const resolved = expandedSetTarget(event.target instanceof Element ? event.target : null, items);
      if (resolved.kind === 'native' || (resolved.kind === 'set' && !cover)) return;
      event.preventDefault();
      openMenu(resolved.kind === 'member' ? resolved.item : null, { x: event.clientX, y: event.clientY, trigger: origin }, hold());
    }}>
      <header>
        {selection && <button type="button" className="group-select" role="checkbox" aria-checked={selection.picked}
          aria-label={t.assets.sets.selectNamed(title)} disabled={selection.disabled} onClick={selection.toggle} data-group-select="">
          {selection.picked === 'mixed' ? <Minus size={14} strokeWidth={2.5} aria-hidden="true" /> : <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
        </button>}
        <a href={origin.hash} tabIndex={-1} onClick={event => {
          if (selection && toggleCardClick(event, selection.active, selection.disabled, selection.toggle)) return;
          if (cover) follow(event, cover.path, origin);
        }} onAuxClick={event => { if (selection?.active) event.preventDefault(); }}
          onKeyDown={event => selectionKey(event, () => selection?.toggle())} onKeyUp={clearCardKeyUp}><strong>{heading ?? title}</strong></a>
        <span>{t.assets.sets.count(count)}</span>
        {cover && <div className="set-hover-actions"><PlateCommands name={title} tabIndex={-1} menu={trigger => {
          const rect = trigger.getBoundingClientRect();
          openMenu(null, { x: rect.left, y: rect.bottom, trigger: origin }, hold());
        }} /></div>}
      </header>
      <div className="set-hover-scroll" data-hover-preview-scroll onScroll={onScroll}>
        <ul className="set-hover-members">
          {folders.map(folder => <li key={folder.href}>
            <a href={folder.href} tabIndex={-1} data-aimed={member.preview?.open && path === folder.cover?.path || undefined}
              onClick={event => { if (selection) toggleCardClick(event, selection.active, selection.disabled, () => selection.toggleFolder?.(folder.id)); }}
              onAuxClick={event => { if (selection?.active) event.preventDefault(); }}
              onKeyDown={event => selectionKey(event, () => selection?.toggleFolder?.(folder.id))} onKeyUp={clearCardKeyUp}>
              {folder.cover ? thumbnail({ ...folder.cover, kind: 'image', size: 0 }) : <span className="set-hover-thumb"><Folder size={32} aria-hidden="true" /></span>}
              <span className="set-hover-folder"><Folder size={14} aria-hidden="true" /><span className="set-hover-name" title={folder.label}>{folder.label}</span><small>{number.format(folder.count)}</small></span>
            </a>
          </li>)}
          {items.map(item => <li key={item.path}>
            <a href={memberHref(item.path)} tabIndex={-1} data-set-hover-member={item.path}
              data-aimed={member.preview?.open && path === item.path || undefined}
              data-picked={selection?.paths?.has(item.path) || undefined}
              data-pointer-source={!!selection?.dragMember || undefined}
              onPointerDown={selection?.dragMember ? event => selection.dragMember?.(event, item, allItems) : undefined}
              onClick={event => {
                if (selection && !event.altKey && (event.ctrlKey || event.metaKey || event.shiftKey)) {
                  event.preventDefault(); event.stopPropagation();
                  if (!selection.disabled) selection.toggleMember(item, items, event.shiftKey);
                  return;
                }
                if (selection && toggleCardClick(event, selection.active, selection.disabled, range => selection.toggleMember(item, items, range))) return;
                follow(event, item.path, event.currentTarget);
              }} onAuxClick={event => { if (selection?.active) event.preventDefault(); }}
              onKeyDown={event => selectionKey(event, range => selection?.toggleMember(item, items, range))} onKeyUp={clearCardKeyUp}>
              {thumbnail(item)}
              <span className="set-hover-name" title={item.name}>{item.name}</span>
            </a>
          </li>)}
        </ul>
        {children}
      </div>
      {open && member.preview && aimed && <HoverPreview {...member.preview} media={aimed} dock />}
    </div>
  </HoverPreview>;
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
