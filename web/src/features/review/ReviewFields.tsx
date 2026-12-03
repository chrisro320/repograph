import { ChevronDown, Plus, X } from 'lucide-react';
import type { Cleanup, Provenance, ReviewField, TaxNode } from '@contract';
import { Button } from '../../design/ui';
import { TreePicker } from '../../shared/TreePicker';
import { cleanupLabels, emptyProvenance, fieldLabels, provenanceLabels, withPendingTags } from './catalog';
import type { Fields } from './catalog';

interface Props {
  fields: Fields;
  tagInput: string;
  inferredCategory: string | null;
  storedCategory: string | null;
  categories: TaxNode[];
  maxLeaf: number | null;
  reviewFields: ReviewField[];
  disabled: boolean;
  inBasket: boolean;
  dirty: boolean;
  edit: (fields: Fields, tagInput: string) => void;
  save: () => void;
}

const provenanceText = ['tool', 'model', 'prompt', 'seed', 'ref_ids', 'human_edit_note'] as const;

function ProvenanceInputs({ value, change }: { value: Provenance | null; change: (next: Provenance | null) => void }) {
  return <details className="review-provenance" data-review="provenance">
    <summary><strong>AI 溯源</strong><span>{value ? '已建檔' : '未建檔'} <ChevronDown size={14} aria-hidden="true" /></span></summary>
    <label className="review-check"><input type="checkbox" checked={value !== null} onChange={e => change(e.target.checked ? { ...emptyProvenance } : null)} />記錄生成與人工校修過程</label>
    {value && <div className="review-provenance-fields">
      {provenanceText.map(key => <label key={key} className="review-field">{provenanceLabels[key]}
        {key === 'prompt' || key === 'human_edit_note' ? <textarea data-review={key} rows={key === 'prompt' ? 4 : 2} value={value[key]}
          onChange={e => change({ ...value, [key]: e.target.value })} />
          : <input data-review={key} type="text" value={value[key]} onChange={e => change({ ...value, [key]: e.target.value })} />}
      </label>)}
    </div>}
  </details>;
}

export function ReviewFields({ fields, tagInput, inferredCategory, storedCategory, categories, maxLeaf, reviewFields, disabled, dirty, inBasket, edit, save }: Props) {
  const addTags = () => edit(withPendingTags(fields, tagInput), '');
  const changeReviewField = (id: string, value: boolean | string) => {
    const next = { ...fields.fields };
    if (value === '') delete next[id]; else next[id] = value;
    edit({ ...fields, fields: next }, tagInput);
  };
  return <form className="review-form" onSubmit={event => { event.preventDefault(); if (dirty && !disabled) save(); }}>
    <fieldset disabled={disabled}>
      <legend>審閱資料</legend>
      <label className="review-field">{fieldLabels.review_note}
        <textarea rows={3} data-review="review_note" placeholder="寫下判斷依據、修改方向或交付要求…" value={fields.review_note}
          onChange={e => edit({ ...fields, review_note: e.target.value }, tagInput)} />
      </label>
      <div className="review-field-row">
        <div className="review-field"><span>{fieldLabels.category}</span>
          <TreePicker label="審閱類別" nodes={categories} maxLeaf={maxLeaf} value={fields.category ?? inferredCategory}
            disabled={disabled} clearable={fields.category !== null} placeholder="未分類"
            onChange={category => edit({ ...fields, category }, tagInput)} />
          {storedCategory !== null && <small>{fields.category === null
            ? '儲存後會改回依規則判定；沒有符合的規則時為未分類。'
            : '清除已設定的類別後，會由規則接手判定。'}</small>}
        </div>
        <label className="review-field">{fieldLabels.cleanup}
          <select data-review="cleanup" value={fields.cleanup ?? ''} onChange={e => edit({ ...fields, cleanup: (e.target.value || null) as Cleanup | null }, tagInput)}>
            <option value="">不標記</option>
            {inBasket && <option value="to_clean">已在清理籃</option>}<option value="to_archive">{cleanupLabels.to_archive}</option>
          </select>
        </label>
      </div>
      <label className="review-field">{fieldLabels.tags}
        <input data-review="tags" value={tagInput} type="text" placeholder="輸入標籤，以逗號分隔" onChange={e => edit(fields, e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addTags(); } }} />
      </label>
      <div className="review-tags">{fields.tags.map((tag, i) => <button type="button" className="review-tag" key={`${i}:${tag}`} aria-label={`移除標籤：${tag}`}
        onClick={() => edit({ ...fields, tags: fields.tags.filter((_, n) => n !== i) }, tagInput)}>{tag}<X size={12} aria-hidden="true" /></button>)}
        {tagInput.trim() && <Button className="review-add-tag" onClick={addTags}><Plus size={13} aria-hidden="true" />加入標籤</Button>}
      </div>
      {reviewFields.map(spec => spec.type === 'bool' ? <label className="review-check" key={spec.id}>
        <input type="checkbox" data-review={`field-${spec.id}`} checked={fields.fields[spec.id] === true}
          onChange={event => changeReviewField(spec.id, event.target.checked)} />{spec.label}</label>
        : <label className="review-field" key={spec.id}>{spec.label}<input type="text" data-review={`field-${spec.id}`}
          value={typeof fields.fields[spec.id] === 'string' ? String(fields.fields[spec.id]) : ''}
          onChange={event => changeReviewField(spec.id, event.target.value)} /></label>)}
      <ProvenanceInputs value={fields.provenance} change={provenance => edit({ ...fields, provenance }, tagInput)} />
      <div className="review-save-row"><small>{dirty ? '有尚未儲存的修改' : '沒有待儲存的修改'}</small>
        <Button type="submit" className="primary" data-review="save" disabled={!dirty || disabled}>儲存資料</Button>
      </div>
    </fieldset>
  </form>;
}
