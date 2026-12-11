import { t } from '../../i18n';
import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { assetComparisonImage, ComparisonTrigger } from '../../shared/ImageComparison';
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
    {draft && <section className="gallery-selection-bar" id="gallery-selection" aria-label={t.assets.selection.selectAssetsInBulk}>
      <div>
        <div className="selection-actions"><strong role="status">{t.assets.selection.selectedCount(draft.paths.size)}</strong>
          {draft.paths.size === 2 && <SelectedComparison paths={draft.paths} />}
          {actions}
          <button type="button" className="button quiet" data-selection="all" onClick={collect} disabled={working !== null || !hasMedia}>
            {working === 'collect' ? t.assets.selection.selecting : t.assets.selection.selectAllResults}</button>
          <button type="button" className="button quiet" data-selection="clear" onClick={clear} disabled={working === 'submit' || (!draft.paths.size && !working)}>{t.assets.shared.clear}</button>
        </div>
        <p id="gallery-selection-hint">{readonlyReason ? <><Lock size={14} aria-hidden="true" />{readonlyReason}</> : !hasMedia && !working ? t.assets.selection.thereAreNoAssetsToSelect :
          <>{t.assets.selection.shiftSelectsARangeMMovesToACategoryOrDragToTheLeftPanel}</>}</p>
      </div>
      {exit}
    </section>}
    {notice && <p className="selection-notice" role="alert" data-selection="notice">
      {notice.kind === 'error' && t.assets.selection.couldNotSelectAllThePreviousSelectionWasKept}{notice.text}
    </p>}
  </>;
}
