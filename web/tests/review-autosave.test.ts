import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import type { createRoot as createReactRoot, Root } from 'react-dom/client';
import type { AssetDetail, AssetMeta, AssetMetaPatch, ReviewField } from '@contract';
import type { api as Api, RequestError as ApiRequestError } from '../src/api';
import type { ReviewFields as FieldsComponent } from '../src/features/review/ReviewFields';
import type { ReviewFeedback as FeedbackComponent } from '../src/features/review/ReviewFeedback';
import type { ReviewEditor, useReviewEditor as EditorHook } from '../src/features/review/useReviewEditor';

const window = new Window({ url: 'http://127.0.0.1/' });
const document = window.document;
let createRoot: typeof createReactRoot;
let root: Root | undefined;
let api: typeof Api;
let RequestError: typeof ApiRequestError;
let ReviewFields: typeof FieldsComponent;
let ReviewFeedback: typeof FeedbackComponent;
let useReviewEditor: typeof EditorHook;

before(async () => {
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true, Element: window.Element,
    HTMLElement: window.HTMLElement, Node: window.Node, localStorage: window.localStorage });
  ({ createRoot } = await import('react-dom/client'));
  ({ api, RequestError } = await import('../src/api'));
  ({ ReviewFields } = await import('../src/features/review/ReviewFields'));
  ({ ReviewFeedback } = await import('../src/features/review/ReviewFeedback'));
  ({ useReviewEditor } = await import('../src/features/review/useReviewEditor'));
  after(() => window.close());
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const reviewFields: ReviewField[] = [
  { id: 'hold', label: 'Hold', type: 'bool', protects: true, protect_label: 'Hold' },
  { id: 'owner', label: 'Owner', type: 'text', protects: false, protect_label: 'Owner' },
];

function emptyMeta(): AssetMeta {
  return { status: 'in_review', category: null, category_source: null, review_note: '', tags: [], cleanup: null,
    provenance: null, fields: {}, suggestion: null, sha256: null, status_sha256: null, updated_at: '' };
}

function asset(path: string): AssetDetail {
  return { path, name: path, ext: 'wav', kind: 'audio', zone: null, size: 1, mtime: '', width: null, height: null,
    status: 'in_review', content_changed: false, category: null, tags: [], cleanup: null, inbound: 0, dup_group: null,
    has_provenance: false, protect: [], category_unknown: false, category_source: null, fields: {}, suggestion: null,
    unit: null, set: null, refs: [], duplicates: [], git_last: null, meta: null };
}

async function open(t: test.TestContext) {
  const timers = new Map<number, () => void>();
  let timerId = 0;
  t.mock.method(window, 'setTimeout', (callback: () => void, delay?: number) => {
    assert.equal(delay, 700);
    timers.set(++timerId, callback);
    return timerId;
  });
  t.mock.method(window, 'clearTimeout', (id?: number) => { if (id !== undefined) timers.delete(id); });
  const stored = new Map<string, AssetMeta>();
  const writes: { path: string; patch: AssetMetaPatch; revision: string }[] = [];
  const saved: string[] = [];
  let heldPath: string | null = null;
  let failure: Error | null = null;
  const held = Promise.withResolvers<void>();
  let version = 0;
  t.mock.method(api, 'patchAsset', async (path: string, patch: AssetMetaPatch, revision: string) => {
    writes.push({ path, patch: structuredClone(patch), revision });
    if (failure) { const error = failure; failure = null; throw error; }
    if (heldPath === path) { heldPath = null; await held.promise; }
    const previous = stored.get(path) ?? emptyMeta();
    const fields = { ...previous.fields };
    for (const [key, value] of Object.entries(patch.fields ?? {})) {
      if (value === null) delete fields[key]; else fields[key] = value;
    }
    const item = { ...previous, ...patch, fields } as AssetMeta;
    stored.set(path, item);
    return { item, revision: `r${++version}` };
  });
  t.mock.method(api, 'planned', async () => ({ revision: 'remote', items: [] }));
  t.mock.method(api, 'asset', async (path: string) => ({ ...asset(path), meta: stored.get(path) ?? null }));
  let editor: ReviewEditor | undefined;
  function View({ path }: { path: string }) {
    const observed = { asset: asset(path), revision: `initial-${path}` };
    const value = useReviewEditor(path, observed, savedPath => { saved.push(savedPath); });
    editor = value;
    return value.copy && createElement('div', null,
      createElement(ReviewFields, { fields: value.copy.draft, tagInput: value.copy.tagInput, reviewFields,
        disabled: value.locked, edit: value.edit, save: value.flush }),
      createElement(ReviewFeedback, { editor: value, reviewFields, continues: false }));
  }
  const mount = document.createElement('div');
  document.body.append(mount);
  root = createRoot(mount as unknown as HTMLElement);
  async function show(path: string) {
    await act(async () => root?.render(createElement(View, { key: path, path })));
  }
  async function tick() {
    const scheduled = [...timers.values()];
    timers.clear();
    await act(async () => { for (const callback of scheduled) callback(); });
  }
  async function settle(condition: () => boolean) {
    for (let attempt = 0; attempt < 30 && !condition(); attempt++) await act(async () => { await setImmediate(); });
    assert.ok(condition());
  }
  return { mount, show, tick, timers, writes, saved, stored, editor: () => editor!, hold: (path: string) => { heldPath = path; },
    fail: (error: Error) => { failure = error; }, held, settle };
}

async function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function blur(selector: string) {
  await act(async () => document.querySelector(selector)!.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
}

test('one idle write coalesces typing, while blur, tags and checkboxes save immediately', async t => {
  const state = await open(t);
  await state.show('one.wav');
  assert.equal(state.mount.querySelector('[data-review="save"]'), null);
  await type('[data-review="review_note"]', 'a');
  await type('[data-review="review_note"]', 'ab');
  await type('[data-review="review_note"]', 'abc');
  assert.equal(state.writes.length, 0);
  assert.equal(state.timers.size, 1);
  await state.tick();
  assert.deepEqual(state.writes.map(write => write.patch), [{ review_note: 'abc' }]);
  assert.equal(state.stored.get('one.wav')?.review_note, 'abc');

  await type('[data-review="field-owner"]', 'Rae');
  await blur('[data-review="field-owner"]');
  assert.deepEqual(state.writes.at(-1)?.patch, { fields: { owner: 'Rae' } });
  await act(async () => document.querySelector<HTMLInputElement>('[data-review="field-hold"]')!.click());
  assert.deepEqual(state.writes.at(-1)?.patch, { fields: { hold: true } });

  await act(async () => document.querySelector<HTMLInputElement>('[data-review="provenance"] input[type="checkbox"]')!.click());
  assert.equal(state.stored.get('one.wav')?.provenance?.tool, '');
  await type('[data-review="tool"]', 'Brush');
  await blur('[data-review="tool"]');
  assert.equal(state.stored.get('one.wav')?.provenance?.tool, 'Brush');

  await type('[data-review="tags"]', 'first, second');
  await act(async () => document.querySelector<HTMLButtonElement>('.review-add-tag')!.click());
  assert.deepEqual(state.stored.get('one.wav')?.tags, ['first', 'second']);
  await act(async () => document.querySelector<HTMLButtonElement>('.review-tag')!.click());
  assert.deepEqual(state.stored.get('one.wav')?.tags, ['second']);
  assert.equal(state.timers.size, 0);
});

test('a conflict retains the draft and saves the resolved comparison without a save button', async t => {
  const state = await open(t);
  await state.show('one.wav');
  state.stored.set('one.wav', { ...emptyMeta(), review_note: 'remote note' });
  state.fail(new RequestError(409, 'conflict', 'changed elsewhere'));
  await type('[data-review="review_note"]', 'my note');
  await blur('[data-review="review_note"]');
  assert.ok(state.editor().conflict);
  assert.equal(document.querySelector<HTMLTextAreaElement>('[data-review="review_note"]')!.value, 'my note');
  await act(async () => state.editor().refreshConflict());
  assert.deepEqual(state.editor().conflict?.latest?.conflicts, ['review_note']);
  await act(async () => state.editor().resolve('review_note', false));
  await act(async () => state.editor().confirm());
  assert.equal(state.timers.size, 1);
  await state.tick();
  assert.equal(state.stored.get('one.wav')?.review_note, 'my note');
  assert.equal(state.writes.at(-1)?.revision, 'remote');
});

test('typing a tag while its earlier value is saving keeps the later value', async t => {
  const state = await open(t);
  await state.show('one.wav');
  state.hold('one.wav');
  await type('[data-review="tags"]', 'one');
  await blur('[data-review="tags"]');
  await type('[data-review="tags"]', 'one-more');
  await act(async () => state.held.resolve());
  assert.equal(document.querySelector<HTMLInputElement>('[data-review="tags"]')!.value, 'one-more');
  await state.tick();
  assert.deepEqual(state.stored.get('one.wav')?.tags, ['one-more']);
});

test('reverting to the previous value during a save is persisted after the save completes', async t => {
  const state = await open(t);
  await state.show('one.wav');
  state.hold('one.wav');
  await type('[data-review="review_note"]', 'temporary');
  await blur('[data-review="review_note"]');
  await type('[data-review="review_note"]', '');
  await act(async () => state.held.resolve());
  assert.equal(state.timers.size, 1);
  await state.tick();
  assert.equal(state.stored.get('one.wav')?.review_note, '');
  assert.deepEqual(state.writes.map(({ patch }) => patch.review_note), ['temporary', '']);
});

test('returning to an asset while its previous draft is saving preserves the newest edit', async t => {
  const state = await open(t);
  await state.show('first.wav');
  state.hold('first.wav');
  await type('[data-review="review_note"]', 'first');
  await blur('[data-review="review_note"]');
  await type('[data-review="review_note"]', 'second');
  await state.show('second.wav');
  await state.show('first.wav');
  await type('[data-review="review_note"]', 'newest');
  await blur('[data-review="review_note"]');
  await act(async () => state.held.resolve());
  await state.settle(() => state.writes.length >= 3);
  assert.equal(state.stored.get('first.wav')?.review_note, 'newest');
});

test('returning after an in-flight save fails keeps the newest draft available to retry', async t => {
  const state = await open(t);
  await state.show('first.wav');
  state.hold('first.wav');
  await type('[data-review="review_note"]', 'first');
  await blur('[data-review="review_note"]');
  await type('[data-review="review_note"]', 'second');
  await state.show('second.wav');
  await state.show('first.wav');
  assert.equal(document.querySelector<HTMLTextAreaElement>('[data-review="review_note"]')!.value, 'second');
  await type('[data-review="review_note"]', 'newest');
  await blur('[data-review="review_note"]');
  await act(async () => state.held.reject(new Error('offline')));
  await state.settle(() => state.editor().notice?.kind === 'failed');
  assert.equal(document.querySelector<HTMLTextAreaElement>('[data-review="review_note"]')!.value, 'newest');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-review="retry"]')!.click());
  assert.equal(state.stored.get('first.wav')?.review_note, 'newest');
});

test('switching assets during an in-flight save preserves both drafts on their own paths', async t => {
  const state = await open(t);
  await state.show('first.wav');
  state.hold('first.wav');
  await type('[data-review="review_note"]', 'first version');
  await blur('[data-review="review_note"]');
  assert.equal(state.writes.length, 1);
  await type('[data-review="review_note"]', 'final first');
  await state.show('second.wav');
  assert.equal(document.querySelector<HTMLTextAreaElement>('[data-review="review_note"]')!.value, '');
  await type('[data-review="review_note"]', 'second draft');
  await blur('[data-review="review_note"]');
  assert.equal(state.stored.get('second.wav')?.review_note, 'second draft');
  await act(async () => state.held.resolve());
  await state.settle(() => state.stored.get('first.wav')?.review_note === 'final first');
  assert.deepEqual(state.writes.map(({ path, patch }) => [path, patch.review_note]), [
    ['first.wav', 'first version'], ['second.wav', 'second draft'], ['first.wav', 'final first'],
  ]);
  assert.equal(state.stored.get('second.wav')?.review_note, 'second draft');
  assert.equal(document.querySelector<HTMLTextAreaElement>('[data-review="review_note"]')!.value, 'second draft');
});
