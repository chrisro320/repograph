import type { DragEventHandler, KeyboardEventHandler, MouseEventHandler } from 'react';
import { Check, Eye } from 'lucide-react';
import type { AssetItem, SetRef } from '@contract';
import { useRead } from '../../api/hooks';
import { StatusDot } from '../../design/ui';
import { number } from '../../shared/format';
import { SetThumb } from '../../shared/SetThumb';

export function SetMemberCard({ item, caption, href, picked, selecting, disabled, toggle, preview }: {
  item: AssetItem; caption: string; href: string; picked: boolean; selecting: boolean; disabled: boolean; toggle: (range: boolean) => void; preview: () => void;
}) {
  const inBasket = item.cleanup === 'to_clean';
  const name = inBasket ? `${item.name}，已在清理籃` : item.name;
  return <li className="set-member" data-picked={picked || undefined}>
    <a href={selecting ? undefined : href} role={selecting ? 'button' : undefined} tabIndex={selecting ? 0 : undefined}
      aria-pressed={selecting ? picked : undefined} aria-disabled={selecting && disabled || undefined} title={item.name}
      aria-label={`${selecting ? '選取' : '審閱'} ${name}`}
      onClick={selecting ? event => { if (!disabled) toggle(event.shiftKey); } : undefined}
      onKeyDown={event => {
        if (event.key !== ' ' && (!selecting || event.key !== 'Enter')) return;
        event.preventDefault();
        if (!disabled && !event.repeat) { if (selecting || event.shiftKey) toggle(event.shiftKey); else preview(); }
      }}>
      <span className="set-member-preview">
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
      }}>{picked && <Check size={15} strokeWidth={3} aria-hidden="true" />}</button>
  </li>;
}

interface PlateProps {
  set: SetRef; cover: AssetItem; href: string; previewHref: string; approve?: () => void; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement>;
  drag?: { onStart: DragEventHandler<HTMLElement>; onEnd: () => void; dragging?: boolean };
  onContextMenu?: MouseEventHandler<HTMLElement>; onContextKeyDown?: KeyboardEventHandler<HTMLElement>;
}

export function SetPlate(props: PlateProps) {
  // The summary contains up to three *existing* neighbours, not necessarily every catalog member.
  return props.set.previews.length ? <ResolvedSetPlate {...props} /> : <SetPlateFace {...props} previews={[]} count={1} />;
}

function ResolvedSetPlate(props: PlateProps) {
  const { set } = props;
  const { resource } = useRead('set', [set.id]);
  const items = resource.state === 'ready' ? resource.data.items : null;
  const paths = set.previews.slice(0, 2);
  return <SetPlateFace {...props} previews={paths.map(path => items?.find(item => item.path === path))}
    count={items?.length ?? (set.previews.length < 3 ? 1 + set.previews.length : null)} />;
}

function SetPlateFace({ set, cover, href, previewHref, approve, current, rememberOrigin, drag, onContextMenu, onContextKeyDown, previews, count }:
  PlateProps & { previews: (AssetItem | undefined)[]; count: number | null }) {
  const proposed = set.state === 'proposed';
  return <article role="listitem" className={`atlas-card plate set-plate${drag?.dragging ? ' is-dragging' : ''}`}>
    <a className="plate-link" data-set-plate={set.id} href={href} aria-current={current ? 'true' : undefined} onClick={rememberOrigin}
      draggable={!!drag} onDragStart={drag?.onStart} onDragEnd={drag?.onEnd} onContextMenu={onContextMenu} onKeyDown={onContextKeyDown}>
      <span className="plate-image set-mosaic" data-thumbs={1 + previews.length}>
        <SetThumb item={cover} kind={cover.kind} width={320} />
        {previews.map((item, i) => <SetThumb key={set.previews[i]} item={item} kind={item?.kind ?? 'image'} />)}
      </span>
      <span className="plate-caption"><span className="plate-name" title={set.title}>{set.title}</span>
        <small className="set-plate-count">素材組{count !== null && ` · ${number.format(count)} 件可閱`}</small>
        <StatusDot quiet label={proposed ? '待核准套組' : '已核准套組'} tone={proposed ? 'warm' : 'good'} /></span>
    </a>
    <div className="plate-actions"><a href={previewHref} onClick={rememberOrigin} aria-label={`快看 ${set.title}`}><Eye size={15} />快看</a>
      <button type="button" disabled={!proposed || !approve} onClick={approve} aria-label={`${proposed ? '整套核准' : '已核准'} ${set.title}`}>
        <Check size={15} />{proposed ? '整套核准' : '已核准'}</button></div>
  </article>;
}
