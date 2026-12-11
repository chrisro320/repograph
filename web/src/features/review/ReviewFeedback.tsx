import { t } from '../../i18n';
import { useEffect, useRef } from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import type { ReviewField } from '@contract';
import { Button } from '../../design/ui';
import { statuses } from '../../shared/format';
import { actions, cleanupLabels, fieldLabels, isStamp, provenanceKeys, provenanceLabels } from './catalog';
import type { Field, Fields } from './catalog';
import { actionName } from './useReviewEditor';
import type { ReviewEditor } from './useReviewEditor';

function FieldValue({ field, fields, reviewFields }: { field: Field; fields: Fields; reviewFields: ReviewField[] }) {
  if (field === 'provenance') {
    const value = fields.provenance;
    return value ? <dl className="review-compare-record">{provenanceKeys.map(key => <div key={key}>
      <dt>{provenanceLabels[key]}</dt><dd>{value[key] || t.review.notFilledIn}</dd>
    </div>)}</dl> : <>{t.review.noProvenanceRecord}</>;
  }
  if (field === 'tags') return fields.tags.length ? <ul>{fields.tags.map((tag, i) => <li key={i}>{tag}</li>)}</ul> : <>{t.review.noTags}</>;
  if (field === 'cleanup') return <>{fields.cleanup ? cleanupLabels[fields.cleanup] : t.review.noMarker}</>;
  if (field === 'fields') return <dl className="review-compare-record">{reviewFields.map(({ id, label }) => {
    const value = fields.fields[id];
    return <div key={id}><dt>{label}</dt><dd>{typeof value === 'boolean' ? (value ? t.review.yes : t.review.no) : value || t.review.notFilledIn}</dd></div>;
  })}</dl>;
  return <>{fields[field] || t.review.notFilledIn}</>;
}

export function ReviewFeedback({ editor, reviewFields, discard, continues, retry }: {
  editor: ReviewEditor; reviewFields: ReviewField[]; discard?: () => void; continues: boolean; retry?: () => void;
}) {
  const { notice, conflict, copy } = editor;
  const box = useRef<HTMLDivElement>(null);
  const kind = conflict?.kind ?? notice?.kind;
  useEffect(() => { if (kind === 'conflict' || kind === 'failed' || kind === 'readonly') box.current?.focus(); }, [kind]);
  const discardAction = discard && <Button className="quiet" onClick={discard}>{continues ? t.review.discardChangesAndContinue : t.review.discardChanges}</Button>;
  if (notice?.kind === 'saving') return <p className="review-feedback" role="status">{t.review.savingAction(actionName(notice.action))}</p>;
  if (notice?.kind === 'readonly') return <div className="review-feedback review-warning" role="alert" ref={box} tabIndex={-1}>
    <p>{notice.error} {t.review.draftRetained}</p>
    {retry && <Button data-review="retry" onClick={retry}>{t.review.retrySavingDetails}</Button>}
    {discardAction}
  </div>;
  if (conflict && copy) {
    const latest = conflict.latest;
    return <div className="review-feedback review-warning" data-review="conflict" ref={box} tabIndex={-1}>
      <h3><CircleAlert size={16} aria-hidden="true" />{latest ? t.review.reviewLatestCatalog : t.review.catalogVersionConflict}</h3>
      {!latest ? <>
        <p role="alert">{conflict.reason || t.review.theCatalogWasUpdatedElsewhereReload}</p>
        {conflict.error && <p role="alert">{t.review.loadFailed(conflict.error)}</p>}
        <Button data-review="conflict-refresh" disabled={conflict.refreshing} onClick={() => void editor.refreshConflict()}>
          <RefreshCw size={14} aria-hidden="true" />{conflict.refreshing ? t.common.loading : t.review.loadLatestVersion}
        </Button>
      </> : <>
        <p>{t.review.currentStatusValue(<strong key="status">{statuses[latest.status]}</strong>)}<br />{t.review.catalogRevisionValue(<code key="revision">{latest.revision}</code>)}</p>
        {conflict.action && conflict.action !== 'fields' && <p>{t.review.previousActionNotApplied(actionName(conflict.action))}</p>}
        {latest.conflicts.length ? <><p>{t.review.theFollowingFieldsHaveConflictingChanges}</p>
          {latest.conflicts.map(key => <section className="review-compare" key={key} data-review={`compare-${key}`}>
            <h4>{fieldLabels[key]}</h4>
            <div><b>{t.review.latestCatalog}</b><div className="review-value"><FieldValue fields={latest.fields} field={key} reviewFields={reviewFields} /></div>
              <Button onClick={() => editor.resolve(key, true)}>{t.review.useCatalog}</Button></div>
            <div><b>{t.review.myDraft}</b><div className="review-value"><FieldValue fields={copy.draft} field={key} reviewFields={reviewFields} /></div>
              <Button onClick={() => editor.resolve(key, false)}>{t.review.keepDraft}</Button></div>
          </section>)}
        </> : <p>{t.review.nonConflictingChangesWereRetained}</p>}
        {latest.conflicts.length > 0 && <p>{t.review.chooseHowToResolveEachField}</p>}
        <Button data-review="conflict-confirm" disabled={latest.conflicts.length > 0} onClick={editor.confirm}>{t.review.confirmComparison}</Button>
      </>}
      {!conflict.refreshing && discardAction}
    </div>;
  }
  if (notice?.kind === 'failed') return <div className="review-feedback review-warning" data-review="write-error" role="alert" ref={box} tabIndex={-1}>
    <h3>{t.review.failedAction(actionName(notice.action))}</h3><p>{notice.error} {t.review.draftRetained}</p>
    <Button data-review="retry" onClick={retry ?? (() => void editor.save(notice.action))}>{t.review.retryAction(actionName(notice.action))}</Button>
    {discardAction}
  </div>;
  if (notice?.kind === 'reviewed') return <div className="review-feedback" role="status">
    <p>{t.review.latestCatalogConfirmed}{notice.action && t.review.actionNotApplied(actionName(notice.action))}</p>
    {retry && <Button onClick={retry}>{continues ? t.review.saveAndContinue : t.review.saveDetails}</Button>}
    {discardAction}
  </div>;
  if (notice?.kind === 'saved') return <p className="review-feedback review-success" role="status" data-review="saved">
    {notice.action && isStamp(notice.action) ? t.review.markedAs(actions[notice.action]) : t.review.reviewDetailsSaved}
    {editor.dirty && t.review.otherChangesAreNotSaved}
  </p>;
  return null;
}
