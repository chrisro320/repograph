import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
import { number } from '../../shared/format';
import type { SelectionState } from './gallerySelection';

function SelectedComparison({ paths }: { paths: ReadonlySet<string> }) {
  const [left, right] = paths;
  const first = useRead('asset', [left]).resource;
  const second = useRead('asset', [right]).resource;
  if (first.state !== 'ready' || second.state !== 'ready' || first.data.kind !== 'image' || second.data.kind !== 'image') return null;
  return <ComparisonTrigger key={`${left}\n${right}`} items={[assetComparisonImage(first.data), assetComparisonImage(second.data)]} />;
}

export function SelectionBar({ state, readonlyReason, hasMedia, collect, clear, actions, exit }: {
  state: SelectionState; readonlyReason: string | null; hasMedia: boolean;
  collect: () => void; clear: () => void; actions: ReactNode; exit: ReactNode;
}) {
  const { draft, working, notice } = state;
  return <>
    {draft && <section className="gallery-selection-bar" id="gallery-selection" aria-label="批次選取素材">
      <div>
        <div className="selection-actions"><strong role="status">{`已選 ${number.format(draft.paths.size)} 件`}</strong>
          {draft.paths.size === 2 && <SelectedComparison paths={draft.paths} />}
          {actions}
          <button type="button" className="button quiet" data-selection="all" onClick={collect} disabled={working !== null || !hasMedia}>
            {working === 'collect' ? '正在選取…' : '全選結果'}</button>
          <button type="button" className="button quiet" data-selection="clear" onClick={clear} disabled={working === 'submit' || (!draft.paths.size && !working)}>清除</button>
        </div>
        <p id="gallery-selection-hint">{readonlyReason ? <><Lock size={14} aria-hidden="true" />{readonlyReason}</> : !hasMedia && !working ? '目前沒有可選取的素材。' :
          <>Shift 選一段 · M 移到類別 · 也可拖到左欄</>}</p>
      </div>
      {exit}
    </section>}
    {notice && <p className="selection-notice" role="alert" data-selection="notice">
      {notice.kind === 'error' && '未能全選，仍保留原選取。'}{notice.text}
    </p>}
  </>;
}
