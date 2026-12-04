import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changes, emptyProvenance, fieldsOf, hasReviewDetails, reconcile, reviewPatch, withPendingTags } from '../src/features/review/catalog';
import type { StampAction } from '../src/features/review/catalog';

const base = fieldsOf(null);

test('each stamp only writes status, even when notes and tags are dirty', () => {
  const draft = { ...base, review_note: '保留草稿', tags: ['背景'] };
  for (const action of ['approved', 'rejected', 'archived', 'in_review', 'draft'] satisfies StampAction[]) {
    assert.deepEqual(reviewPatch(action, base, draft), { status: action });
  }
  assert.deepEqual(reviewPatch('fields', base, draft), { tags: ['背景'], review_note: '保留草稿' });
  assert.deepEqual(reviewPatch('basket', base, draft), { cleanup: 'to_clean' });
});

test('category decisions and other review edits never submit each other', () => {
  const draft = { ...base, category: 'building', review_note: '保留草稿' };
  assert.deepEqual(reviewPatch('category', base, draft), { category: 'building' });
  assert.deepEqual(reviewPatch('fields', base, draft), { review_note: '保留草稿' });
  assert.deepEqual(reviewPatch('category', draft, base), { category: null });
  assert.deepEqual(reviewPatch('category', base, base), {});
});

test('more stays collapsed for untouched material but opens for other recorded review work', () => {
  assert.equal(hasReviewDetails('unreviewed', base), false);
  assert.equal(hasReviewDetails('unreviewed', { ...base, category: 'building', fields: { keep: false, owner: '' } }), false);
  for (const status of ['planned', 'in_review', 'rejected', 'approved', 'archived', 'draft'] as const) {
    assert.equal(hasReviewDetails(status, base), true);
  }
  for (const patch of [{ review_note: '等候校修' }, { tags: ['城鎮'] }, { cleanup: 'to_clean' as const },
    { cleanup: 'to_archive' as const }, { fields: { keep: true } }, { fields: { owner: '美術' } }, { provenance: emptyProvenance }]) {
    assert.equal(hasReviewDetails('unreviewed', { ...base, ...patch }), true);
  }
});

test('rebasing retains the latest unrelated fields, never PATCHing them back', () => {
  const mine = { ...base, review_note: '校修', category: '介面' };
  const latest = { ...base, cleanup: 'to_clean' as const, tags: ['icon', 'A, B'] };
  const result = reconcile(base, mine, latest);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.draft, { ...latest, review_note: '校修', category: '介面' });
  assert.deepEqual(changes(latest, result.draft), { review_note: '校修', category: '介面' });
});

test('overlapping edits require a choice; equivalent changes do not', () => {
  const mine = { ...base, review_note: '保留', category: '新', tags: ['甲'] };
  const latest = { ...base, review_note: '重製', category: '新', tags: ['乙'] };
  const { conflicts, draft } = reconcile(base, mine, latest);
  assert.deepEqual(conflicts, ['review_note', 'tags']);
  assert.deepEqual(draft, mine);
  assert.deepEqual(changes(latest, { ...draft, review_note: latest.review_note }), { tags: ['甲'] });
});

test('whole-record provenance preserves independent edits including exact seed', () => {
  const existing = { ...base, provenance: { ...emptyProvenance, tool: '繪圖板' } };
  const mine = { ...existing, provenance: { ...existing.provenance, prompt: '  第一行\n第二行', seed: '000123456789876543210' } };
  const latest = { ...existing, provenance: { ...existing.provenance, tool: '新工具', human_edit_note: '更新' } };
  const { conflicts, draft } = reconcile(existing, mine, latest);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(changes(latest, draft), { provenance: { ...latest.provenance, prompt: mine.provenance.prompt, seed: mine.provenance.seed } });
  assert.deepEqual(reconcile(existing, { ...mine, provenance: null }, latest).conflicts, ['provenance']);
});

test('concurrent creation of provenance preserves non-overlapping subfields', () => {
  const mine = { ...base, provenance: { ...emptyProvenance, prompt: '待審' } };
  const latest = { ...base, provenance: { ...emptyProvenance, model: 'v2' } };
  const merged = reconcile(base, mine, latest);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.draft.provenance, { ...mine.provenance, model: 'v2' });
  assert.deepEqual(reconcile(base, mine, { ...latest, provenance: { ...latest.provenance, prompt: '已有提示詞' } }).conflicts, ['provenance']);
});

test('input adds tags without modifying existing tags containing punctuation', () => {
  const fields = { ...base, tags: ['A, B'] };
  assert.deepEqual(withPendingTags(fields, '背景， 圖片, 背景\n').tags, ['A, B', '背景', '圖片']);
  assert.deepEqual(withPendingTags(fields, '   ').tags, ['A, B']);
});

test('custom fields PATCH only changed keys and use null for deletion', () => {
  const before = { ...base, fields: { hold: true, owner: '原值', untouched: false } };
  const after = { ...base, fields: { owner: '新值', untouched: false } };
  assert.deepEqual(reviewPatch('fields', before, after), { fields: { hold: null, owner: '新值' } });
  const remote = { ...before, fields: { ...before.fields, untouched: true } };
  const { conflicts, draft } = reconcile(before, after, remote);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(draft.fields, { owner: '新值', untouched: true });
  assert.deepEqual(reconcile(before, after, { ...remote, fields: { ...remote.fields, owner: '他人修改' } }).conflicts, ['fields']);
});
