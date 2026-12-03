import { useId } from 'react';
import type { MouseEventHandler } from 'react';
import { AudioLines, Box, Check, FileImage, FilePlus2, Film, Layers3, Link2, Lock } from 'lucide-react';
import type { AssetItem, EffectiveStatus, PlannedItem, ReviewField } from '@contract';
import { Stamp } from '../../design/ui';
import { bytes } from '../../shared/format';
import { ContactImage } from '../../shared/previews';
import { protectionText } from '../../shared/protection';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { kindOptions, statusOptions } from './galleryQuery';

export interface CardStamp { path: string; revision: string; status: EffectiveStatus }
interface Navigation { href: string; current: boolean; rememberOrigin: MouseEventHandler<HTMLAnchorElement> }
interface Choice { picked: boolean; disabled: boolean; toggle: (range: boolean) => void }

export function AssetPlate({ asset, stamp, navigation, choice, categories, reviewFields }: {
  asset: AssetItem; stamp: CardStamp | null; navigation: Navigation; choice: Choice | null; categories: CategoryIndex; reviewFields: ReviewField[];
}) {
  const id = useId();
  const reason = asset.protect.length ? `受保護：${protectionText(asset.protect, reviewFields)}` : null;
  const category = categoryPath(categories, asset.category);
  const proposed = asset.suggestion?.category;
  const proposal = proposed ? proposed !== asset.category && `建議：${categoryPath(categories, proposed)}` : asset.suggestion && '待確認建議';
  const rule = asset.category_source === 'rule';
  const body = <>
    <span className="plate-image">
      {asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} />
        : <span className="media-token">{asset.kind === 'model' ? <Box size={35} strokeWidth={1.3} /> : <AudioLines size={35} strokeWidth={1.3} />}<span>{kindOptions[asset.kind]}</span></span>}
      {asset.kind === 'video' && <span className="plate-film"><Film size={15} />影片</span>}
      {reason && <span className="plate-lock" data-selection="lock" role="img" aria-label={reason} title={reason}><Lock size={13} aria-hidden="true" /></span>}
      {choice && <span className="plate-check" aria-hidden="true">{choice.picked && <Check size={13} strokeWidth={3} />}</span>}
      {stamp?.path === asset.path && stamp.status === asset.status && <Stamp key={stamp.revision} label={statusOptions[asset.status]} positive={asset.status === 'approved'} />}
    </span>
    {reason && <span id={id} className="plate-lock-note">{reason}</span>}
    <span className="plate-name" title={asset.path}>{asset.name}</span>
    {/* While selecting, why a plate cannot enter the basket replaces its details line (same height, no hover needed). */}
    {choice && reason ? <span className="plate-details plate-protected" title={reason}>{reason}</span>
      : <span className="plate-details"><span className={`plate-status status-${asset.status}`}><i />{statusOptions[asset.status]}</span><span>{asset.ext.toUpperCase()} · {bytes(asset.size)}</span>
        {asset.dup_group ? <Layers3 size={13} aria-label="重複素材" /> : asset.inbound > 0 ? <Link2 size={13} aria-label={`${asset.inbound} 筆引用`} /> : null}</span>}
    <span className="plate-classification">
      {(asset.category !== null || !proposal) && <span className="plate-category-row">
        <span className="plate-category" title={asset.category_unknown ? '這個類別已不在目前的類別樹' : category}>{asset.category_unknown ? '⚠ ' : ''}{category}</span>
        {rule && <span className="plate-category-source">依規則判定</span>}
      </span>}
      {(proposal || asset.suggestion?.needs_vision) && <span className="plate-category-row">
        {proposal && <span className="plate-category plate-suggested" title={proposal}>{proposal}</span>}
        {asset.suggestion?.needs_vision && <span className="plate-vision">需看圖</span>}
      </span>}
    </span>
  </>;
  return <article role="listitem" className="plate">
    {choice ? <button type="button" className="plate-link" data-select-path={asset.path} aria-pressed={choice.picked} aria-label={`選取 ${asset.path}`}
      aria-describedby={reason ? id : undefined} disabled={choice.disabled} onClick={event => choice.toggle(event.shiftKey)} onKeyDown={event => {
        if (event.shiftKey && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (!event.repeat) choice.toggle(true);
        }
      }}>{body}</button> : <a className="plate-link" href={navigation.href} onClick={navigation.rememberOrigin} aria-current={navigation.current ? 'true' : undefined}
        aria-label={`審閱 ${asset.name}`} aria-describedby={reason ? id : undefined}>{body}</a>}
  </article>;
}

export function PlannedPlate({ plan, navigation, selecting, categories }: { plan: PlannedItem; navigation: Navigation; selecting: boolean; categories: CategoryIndex }) {
  const body = <><span className="plate-image planned-image"><FilePlus2 size={27} strokeWidth={1.3} /><b>待生</b><code>{plan.id}</code></span>
    <span className="plate-name" title={plan.title}>{plan.title}</span>
    <span className="plate-details"><span>{selecting ? '需求單不列入選取' : plan.fulfilled ? '已產出檔案' : '尚未產出'}</span><FileImage size={13} aria-hidden="true" /></span>
    <span className="plate-classification"><span className="plate-category">{categoryPath(categories, plan.category)}</span></span></>;
  return <article role="listitem" className="plate planned-plate">
    {selecting ? <button type="button" className="plate-link" disabled aria-label={`待生需求「${plan.title}」不列入選取`}>{body}</button>
      : <a className="plate-link" href={navigation.href} onClick={navigation.rememberOrigin} aria-current={navigation.current ? 'true' : undefined}>{body}</a>}
  </article>;
}
