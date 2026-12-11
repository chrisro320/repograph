import { percent, t } from '../../i18n';
import { useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AssetDetail, SecondOpinion, TaxNode } from '@contract';
import { api, UserFacingError } from '../../api';
import { errorMessage, useMeta } from '../../api/hooks';
import { Check } from 'lucide-react';
import { Button } from '../../design/ui';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import type { CategoryPreviewController } from '../../shared/CategoryPreviewPopover';
import { findCategoryNode, taxonomyHasVisuals } from '../../shared/categoryPreview';

const skipped = { no_suggestion: t.review.thisFileHasNoSuggestionsTo, not_found: t.review.fileNotFound, unknown_category: t.review.theSuggestedCategoryIsNoLonger };
const categorySources = { rule: t.review.determinedByRules, agent: t.review.acceptedSuggestion, human: t.review.setManually, set: t.review.inheritedFromSet };

export type SuggestionDecision = 'accept' | 'dismiss' | { category: string };
export const removedCategoryName = (id: string) => id.split('/').at(-1) || id;
const rebuildLabel = (id: string) => t.review.rebuildCategory(removedCategoryName(id));
const confidenceLevel = (value: number) => value >= 0.8 ? t.review.high : value >= 0.5 ? t.review.medium : t.review.low;

function modelName(value: string) {
  return value.replace(/^[\w.-]+\//, '').replace(/[:-]/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function pendingDisagreement({ suggestion, meta }: AssetDetail) {
  const other = meta?.second_opinion;
  return suggestion && other && suggestion.at === other.suggestion_at && suggestion.sha256 === other.sha256 &&
    suggestion.category !== other.category ? other : null;
}

export async function writeSuggestion(path: string, action: SuggestionDecision, revision: string) {
  if (typeof action === 'object') {
    const { item } = await api.moveAssets({ paths: [path], sets: [], category: action.category }, revision);
    if (!item.moved) throw new UserFacingError(t.review.noFilesWereCategorized);
    return;
  }
  const { item } = await (action === 'accept' ? api.acceptSuggestions : api.dismissSuggestions)([path], revision);
  const first = item.skipped[0];
  if (first) throw new UserFacingError(skipped[first.reason]);
}

export function useReviewSuggestion() {
  const [error, setError] = useState('');
  const [writing, setWriting] = useState(false);
  const busy = useRef(false);
  async function write(operation: () => Promise<void>) {
    if (busy.current) return false;
    busy.current = true;
    setWriting(true);
    setError('');
    try {
      await operation();
      return true;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    }
    finally { busy.current = false; setWriting(false); }
  }
  return { write, error, writing };
}

interface Props {
  disagreement: SecondOpinion | null;
  asset: AssetDetail; nodes: TaxNode[];
  compact: boolean; acceptKey?: boolean; disabled: boolean; taxonomyReady: boolean; writing: boolean; error: string; actionRail?: HTMLDivElement | null;
  accept: () => void; dismiss: () => void; choose: (category: string) => void; rebuild: (category: string) => void;
  createCategory?: (label: string, parent: string | null) => Promise<string>; maxLeaf: number | null;
  openSet: (id: string) => void;
}

export function ReviewClassification({ asset, nodes, disagreement, compact, acceptKey = compact, disabled, taxonomyReady, writing, error, actionRail,
  accept, dismiss, choose, rebuild, createCategory, maxLeaf, openSet }: Props) {
  const { meta } = useMeta();
  const categories = useMemo(() => indexCategories(nodes), [nodes]);
  const sectionRef = useRef<HTMLElement>(null);
  const visuals = useMemo(() => taxonomyHasVisuals(nodes), [nodes]);
  const preview = useCategoryPreview(!visuals);
  const { suggestion, category, category_source: source, set } = asset;
  const currentNode = category && !asset.category_unknown ? findCategoryNode(nodes, category) : null;
  const suggestedNode = suggestion?.category ? findCategoryNode(nodes, suggestion.category) : null;
  const disagreementNode = disagreement?.category ? findCategoryNode(nodes, disagreement.category) : null;
  const level = suggestion && confidenceLevel(suggestion.confidence);
  const locked = disabled || !taxonomyReady;
  const removed = (category: string | null | undefined) => !!(taxonomyReady && category && !categories.has(category));
  const missingSuggestion = removed(suggestion?.category) ? suggestion!.category : null;
  const missingDisagreement = removed(disagreement?.category) ? disagreement!.category : null;
  const actions = suggestion && (disagreement ? <div className="suggestion-actions">
    <TreePicker label={t.review.chooseAnotherCategory} placeholder={t.review.chooseAnotherCategory2} triggerClassName="button review-opinion-picker"
      nodes={nodes} maxLeaf={maxLeaf} value={null} clearable={false} disabled={locked}
      onChange={category => { if (category === suggestion.category) accept(); else if (category !== null) choose(category); }}
      onCreate={createCategory} />
    <Button className="quiet" disabled={locked} aria-keyshortcuts={acceptKey ? 'X' : undefined}
      onClick={dismiss}>{t.common.ignore}{acceptKey && <> <kbd>X</kbd></>}</Button>
  </div> : <div className="suggestion-actions">
    <Button className="primary" disabled={locked} aria-keyshortcuts={acceptKey ? 'Enter' : undefined}
      onClick={accept}>{missingSuggestion ? rebuildLabel(missingSuggestion) : t.review.acceptSuggestion}{acceptKey && <> <kbd>Enter</kbd></>}</Button>
    <Button className="quiet" disabled={locked} aria-keyshortcuts={acceptKey ? 'X' : undefined}
      onClick={dismiss}>{t.common.ignore}{acceptKey && <> <kbd>X</kbd></>}</Button>
  </div>);
  return <section ref={sectionRef} className="review-classification" aria-label={t.review.category}>
    {suggestion && disagreement ? <div className="review-disagreement" role="group" aria-label={t.review.theModelsDisagree}>
      <div className="review-disagreement-heading"><strong>{t.review.theModelsDisagree}</strong>
        <span
          onPointerEnter={visuals && currentNode ? event => preview.enter({ node: currentNode, anchor: event.currentTarget }, event) : undefined}
          onPointerLeave={visuals && currentNode ? event => preview.leave(event.currentTarget) : undefined}
        >{t.review.currentCategoryValue(asset.category_unknown ? t.review.removedCategory : categoryPath(categories, category))}</span></div>
      <div className="review-opinions">
        <Opinion label={t.review.originalSuggestion} model={modelName(suggestion.model ?? suggestion.by)} reason={suggestion.reason} confidence={suggestion.confidence}
          category={suggestion.category} node={suggestedNode} preview={visuals ? preview : undefined} categories={categories} disabled={locked}
          removed={missingSuggestion} onChoose={accept} />
        <Opinion label={t.review.independentReview} model={modelName(disagreement.model || disagreement.provider)} reason={disagreement.reason}
          confidence={disagreement.confidence} category={disagreement.category} node={disagreementNode} preview={visuals ? preview : undefined} categories={categories} disabled={locked}
          removed={missingDisagreement}
          onChoose={disagreement.category === null ? undefined : () => {
            if (missingDisagreement) rebuild(missingDisagreement);
            else if (disagreement.category !== null) choose(disagreement.category);
          }} />
      </div>
    </div> : suggestion ? <dl className="review-comparison">
      <div
        onPointerEnter={visuals && currentNode ? event => preview.enter({ node: currentNode, anchor: event.currentTarget }, event) : undefined}
        onPointerLeave={visuals && currentNode ? event => preview.leave(event.currentTarget) : undefined}
      ><dt>{t.review.currentCategory}</dt><dd>{asset.category_unknown ? t.review.removedCategory : categoryPath(categories, category)}</dd></div>
      <div
        onPointerEnter={visuals && suggestedNode ? event => preview.enter({ node: suggestedNode, anchor: event.currentTarget }, event) : undefined}
        onPointerLeave={visuals && suggestedNode ? event => preview.leave(event.currentTarget) : undefined}
      ><dt>{t.review.suggestedCategory}</dt><dd>{suggestion.category ? categoryPath(categories, suggestion.category) : t.review.keepCurrentCategory}
        {missingSuggestion && <small>{t.review.originalCategoryRemovedSuffix()}</small>}</dd></div>
    </dl> : (!compact || !set || source !== 'set' || asset.category_unknown) && <p><strong>{compact && set ? t.review.thisFileSCategory : t.review.category}</strong> · <span
      onPointerEnter={visuals && currentNode ? event => preview.enter({ node: currentNode, anchor: event.currentTarget }, event) : undefined}
      onPointerLeave={visuals && currentNode ? event => preview.leave(event.currentTarget) : undefined}
    >{categoryPath(categories, category)}</span>
      {source && !compact && <small> · {categorySources[source]}</small>}
      {asset.category_unknown && <small>{t.review.outsideCategoryTreeSuffix()}</small>}</p>}
    {set && <p className="review-membership">{t.review.setMembership(<button key="set-link" className="review-set-link" type="button" onClick={() => openSet(set.id)}>
      {compact ? t.review.openAssetSetFilePage : t.review.setWithRole(set.title, meta?.set_roles.find(r => r.id === set.role)?.label ?? set.role)}</button>, compact)}</p>}
    {suggestion && !disagreement && <div className="review-suggestion">
      {suggestion.needs_vision && <header><span className="review-vision">{t.review.imageReviewNeeded}</span></header>}
      {suggestion.reason && <p>{suggestion.reason}</p>}
      {!compact && <>
        <div className="suggestion-byline"><span>{suggestion.by}</span><span title={t.review.confidenceTitle(suggestion.confidence, percent.format(suggestion.confidence))}>{t.review.confidenceValue(level ?? '')}</span></div>
        {suggestion.tags.length > 0 && <p>{t.review.suggestedTags(suggestion.tags)}</p>}
      </>}
    </div>}
    {actionRail ? createPortal(actions, actionRail) : actions}
    {writing && <small role="status">{t.review.updatingCatalog}</small>}
    {error && <p className="review-warning" role="alert">{error}</p>}
    {visuals && <CategoryPreviewPopover controller={preview} containerRef={sectionRef} />}
  </section>;
}

function Opinion({ label, model, reason, confidence, category, node, preview, categories, disabled, removed, onChoose }: {
  label: string; model: string; reason: string | null; confidence: number; category: string | null;
  node: TaxNode | null; preview?: CategoryPreviewController;
  categories: CategoryIndex; disabled: boolean; removed: string | null; onChoose?: () => void;
}) {
  const id = useId();
  const path = category ? categoryPath(categories, category) : t.review.noSuitableCategory;
  const action = removed ? rebuildLabel(removed) : t.review.useThisCategory;
  const Card = onChoose ? 'button' : 'div';
  const canPreview = !!(preview && node);
  return <Card className="review-opinion" type={onChoose ? 'button' : undefined} disabled={onChoose ? disabled : undefined}
    onClick={() => { preview?.dismiss(); onChoose?.(); }}
    onPointerEnter={canPreview ? event => preview.enter({ node, anchor: event.currentTarget }, event) : undefined}
    onPointerLeave={canPreview ? event => preview.leave(event.currentTarget) : undefined}
    aria-label={onChoose ? removed ? t.review.chooseOpinion(action, label) : t.review.acceptOpinion(label, path) : label}
    aria-describedby={`${id}-reason ${id}-model ${id}-level`}>
    <span className="review-opinion-label">{label}</span>
    <strong className="review-opinion-path" title={canPreview ? undefined : path}>{removed ? t.review.originalCategoryRemoved : path}</strong>
    <span id={`${id}-reason`} className="review-opinion-reason" title={reason || undefined}>{reason || t.review.noReasonGiven}</span>
    <span id={`${id}-model`} className="review-opinion-model" title={model}>{model}</span>
    <span id={`${id}-level`} className="review-opinion-level">{t.review.confidenceValue(confidenceLevel(confidence))}</span>
    {onChoose && <span className="review-opinion-pick"><Check size={14} aria-hidden="true" />{action}</span>}
  </Card>;
}
