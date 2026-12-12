import { t } from '../../i18n';
import { useId } from 'react';
import type { KeyboardEventHandler, MouseEventHandler, PointerEventHandler } from 'react';
import { AudioLines, Box, Check, FilePlus2, Lock, MoreHorizontal } from 'lucide-react';
import type { AssetItem, EffectiveStatus, PlannedItem, ReviewField } from '@contract';
import { Stamp, StatusDot } from '../../design/ui';
import { changedContentLabel } from '../../shared/format';
import { HoverPreview, useHoverPreview } from '../../shared/HoverPreview';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { isPlainNavigationClick, markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { kindOptions, statusOptions } from './galleryQuery';
import { StackPlate } from './StackDrag';

export interface CardStamp { path: string; revision: string; status: EffectiveStatus }
interface Navigation { href: string; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement> }
interface Choice { picked: boolean; disabled: boolean; toggle: (range: boolean) => void }
export interface PlateDrag { start: PointerEventHandler<HTMLElement>; dragging: boolean }
const tones = { approved: 'good', in_review: 'warm', rejected: 'alert', unreviewed: 'empty', archived: 'neutral', planned: 'warm', draft: 'neutral' } as const;

export function AssetPlate({ asset, stamp, navigation, choice, reviewFields, drag, menu, tabbable, hoverEnabled = true, onContextMenu, onContextKeyDown }: {
  asset: AssetItem; stamp: CardStamp | null; navigation: Navigation; choice: Choice | null; reviewFields: ReviewField[]; drag?: PlateDrag;
  tabbable?: boolean; hoverEnabled?: boolean;
  menu: (trigger: HTMLElement) => void;
  onContextMenu?: MouseEventHandler<HTMLElement>; onContextKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  const id = useId();
  const hover = useHoverPreview(hoverEnabled && !choice && !drag?.dragging, 380);
  const tab = tabbable === false ? -1 : undefined;
  const reason = asset.protect.length ? t.assets.plates.protected(protectionText(asset.protect, reviewFields)) : null;
  const description = reason ? id : undefined;
  const status = asset.content_changed ? changedContentLabel : statusOptions[asset.status];
  const body = <>
    <span className={`plate-image${asset.kind === 'image' ? ' plate-still' : ''}`} data-shared-media={asset.path} data-shared-role="card"
      onPointerEnter={hover.trigger} onPointerLeave={hover.leave}>
      {asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} eager />
        : asset.kind === 'model' ? <ModelThumbnail path={asset.path} mtime={asset.mtime} size={asset.size} eager
          fallback={<span className="media-token"><Box size={32} strokeWidth={1.5} aria-hidden="true" /><span>{kindOptions.model}</span></span>} />
          : <span className="media-token"><AudioLines size={32} strokeWidth={1.5} aria-hidden="true" /><span>{kindOptions.audio}</span></span>}
      {choice && reason && <span className="plate-lock" data-selection="lock" role="img" aria-label={reason} title={reason}><Lock size={14} aria-hidden="true" /></span>}
      {choice && <span className="plate-check" aria-hidden="true"><Check size={14} strokeWidth={2.5} /></span>}
      {stamp?.path === asset.path && stamp.status === asset.status && <Stamp key={stamp.revision} label={statusOptions[asset.status]} positive={asset.status === 'approved'} />}
    </span>
    {reason && <span id={id} className={choice ? 'plate-lock-note' : 'visually-hidden'}>{reason}</span>}
    <span className="plate-caption"><span className="plate-name" title={asset.name}>{asset.name}</span><StatusDot quiet label={status} tone={tones[asset.status]} /></span>
  </>;
  return <StackPlate card={{ path: asset.path, title: asset.name, category: asset.category, memberOf: asset.set }} className={`atlas-card plate${drag?.dragging ? ' is-dragging' : ''}`}>
    {choice ? <button type="button" className="plate-link" tabIndex={tab} data-plate-path={asset.path} data-select-path={asset.path} aria-pressed={choice.picked} aria-label={t.assets.plates.selectWithStatus(asset.path, status)}
      aria-describedby={description} disabled={choice.disabled} data-pointer-source={!!drag && !choice.disabled || undefined}
      onPointerDown={choice.disabled ? undefined : drag?.start} onContextMenu={onContextMenu}
      onClick={event => choice.toggle(event.shiftKey)} onKeyDown={event => {
        onContextKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (!event.repeat) choice.toggle(true);
        }
      }}>{body}</button> : <a className="plate-link" tabIndex={tab} data-plate-path={asset.path} href={navigation.href}
        onClick={event => {
          if (!isPlainNavigationClick(event)) return;
          markSharedMediaOrigin(event.currentTarget, asset.path, 'card', event.currentTarget.hash);
          navigation.rememberOrigin(event);
        }} aria-current={navigation.current ? 'true' : undefined}
        data-pointer-source={!!drag || undefined} onPointerDown={drag?.start} onContextMenu={onContextMenu} onKeyDown={onContextKeyDown}
        aria-label={t.assets.plates.reviewWithStatus(asset.name, status)} aria-describedby={description}>{body}</a>}
    {!choice && <div className="plate-actions"><PlateCommands name={asset.name} menu={menu} tabIndex={tab} /></div>}
    {hover.preview && <HoverPreview {...hover.preview} media={asset} />}
  </StackPlate>;
}

export function PlateCommands({ name, menu, tabIndex }: { name: string; menu: (trigger: HTMLElement) => void; tabIndex?: number }) {
  return <button type="button" title={t.common.moreActions} aria-label={t.assets.plates.moreActions(name)} aria-haspopup="menu" tabIndex={tabIndex}
    onClick={event => menu(event.currentTarget)}><MoreHorizontal size={16} aria-hidden="true" /></button>;
}

export function PlannedPlate({ plan, label, navigation, selecting, tabbable }: { plan: PlannedItem; label: string; navigation: Navigation; selecting: boolean; tabbable?: boolean }) {
  const status = plan.fulfilled ? t.assets.shared.fileReady : plan.status === 'planned' ? label : statusOptions[plan.status];
  const body = <><span className="plate-image planned-image"><FilePlus2 size={32} strokeWidth={1.5} />{label}</span>
    <span className="plate-caption"><span className="plate-name" title={plan.title}>{plan.title}</span><StatusDot quiet label={status} tone={plan.fulfilled ? 'good' : 'warm'} /></span></>;
  return <article role="listitem" className="atlas-card plate planned-plate">
    {selecting ? <button type="button" className="plate-link" disabled aria-label={t.assets.plates.planExcluded(label, plan.title)}>{body}</button>
      : <a className="plate-link" tabIndex={tabbable === false ? -1 : undefined} href={navigation.href} onClick={navigation.rememberOrigin}
        data-file-path={plan.fulfilled ? plan.target_path : undefined} data-copy-path={!plan.fulfilled ? plan.target_path : undefined}
        aria-current={navigation.current ? 'true' : undefined}>{body}</a>}
  </article>;
}
