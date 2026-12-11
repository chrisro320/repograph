import { t } from '../../i18n';
import { ChevronDown, Plus, X } from 'lucide-react';
import type { Provenance, ReviewField } from '@contract';
import { Button } from '../../design/ui';
import { emptyProvenance, fieldLabels, provenanceLabels, withPendingTags } from './catalog';
import type { Fields } from './catalog';

interface Props {
  fields: Fields;
  tagInput: string;
  reviewFields: ReviewField[];
  disabled: boolean;
  dirty: boolean;
  edit: (fields: Fields, tagInput: string) => void;
  save: () => void;
}

const provenanceText = ['tool', 'model', 'prompt', 'seed', 'ref_ids', 'human_edit_note'] as const;

function ProvenanceInputs({ value, change }: { value: Provenance | null; change: (next: Provenance | null) => void }) {
  return <details className="review-provenance" data-review="provenance">
    <summary><strong>{t.review.aiProvenance}</strong><span>{value ? t.review.recorded : t.review.notRecorded} <ChevronDown size={14} aria-hidden="true" /></span></summary>
    <label className="review-check"><input type="checkbox" checked={value !== null} onChange={e => change(e.target.checked ? { ...emptyProvenance } : null)} />{t.review.recordGenerationAndHumanEditing}</label>
    {value && <div className="review-provenance-fields">
      {provenanceText.map(key => <label key={key} className="review-field">{provenanceLabels[key]}
        {key === 'prompt' || key === 'human_edit_note' ? <textarea data-review={key} rows={key === 'prompt' ? 4 : 2} value={value[key]}
          onChange={e => change({ ...value, [key]: e.target.value })} />
          : <input data-review={key} type="text" value={value[key]} onChange={e => change({ ...value, [key]: e.target.value })} />}
      </label>)}
    </div>}
  </details>;
}

export function ReviewFields({ fields, tagInput, reviewFields, disabled, dirty, edit, save }: Props) {
  const addTags = () => edit(withPendingTags(fields, tagInput), '');
  const changeReviewField = (id: string, value: boolean | string) => {
    const next = { ...fields.fields };
    if (value === '') delete next[id]; else next[id] = value;
    edit({ ...fields, fields: next }, tagInput);
  };
  return <form className="review-form" onSubmit={event => { event.preventDefault(); if (dirty && !disabled) save(); }}>
    <fieldset disabled={disabled}>
      <legend>{t.review.reviewDetails}</legend>
      <label className="review-field">{fieldLabels.review_note}
        <textarea rows={3} data-review="review_note" placeholder={t.review.writeTheReasoningRevisionDirectionOr} value={fields.review_note}
          onChange={e => edit({ ...fields, review_note: e.target.value }, tagInput)} />
      </label>
      <label className="review-field">{fieldLabels.tags}
        <input data-review="tags" value={tagInput} type="text" placeholder={t.review.enterTagsSeparatedByCommas} onChange={e => edit(fields, e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addTags(); } }} />
      </label>
      <div className="review-tags">{fields.tags.map((tag, i) => <button type="button" className="review-tag" key={`${i}:${tag}`} aria-label={t.review.removeTag(tag)}
        onClick={() => edit({ ...fields, tags: fields.tags.filter((_, n) => n !== i) }, tagInput)}>{tag}<X size={14} aria-hidden="true" /></button>)}
        {tagInput.trim() && <Button className="review-add-tag" onClick={addTags}><Plus size={14} aria-hidden="true" />{t.review.addTags}</Button>}
      </div>
      {reviewFields.map(spec => spec.type === 'bool' ? <label className="review-check" key={spec.id}>
        <input type="checkbox" data-review={`field-${spec.id}`} checked={fields.fields[spec.id] === true}
          onChange={event => changeReviewField(spec.id, event.target.checked)} />{spec.label}</label>
        : <label className="review-field" key={spec.id}>{spec.label}<input type="text" data-review={`field-${spec.id}`}
          value={typeof fields.fields[spec.id] === 'string' ? String(fields.fields[spec.id]) : ''}
          onChange={event => changeReviewField(spec.id, event.target.value)} /></label>)}
      <ProvenanceInputs value={fields.provenance} change={provenance => edit({ ...fields, provenance }, tagInput)} />
      <div className="review-save-row"><small>{dirty ? t.review.unsavedChanges : t.review.noUnsavedChanges}</small>
        <Button type="submit" className="primary" data-review="save" disabled={!dirty || disabled}>{t.review.saveDetails}</Button>
      </div>
    </fieldset>
  </form>;
}
