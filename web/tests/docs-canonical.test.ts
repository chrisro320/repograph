import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DocSummary } from '@contract';
import { docs } from '../mock/snapshot/documents';
import { isDocHome, readDocLocation } from '../src/features/docs/groups';
import { findShelfDocs } from '../src/shared/docSearch';

const doc = (path: string, maturity: DocSummary['maturity'], excerpt = '角色設計'): DocSummary => ({ ...docs[0], title: path, path, excerpt, maturity });

test('current settled matches from excerpts precede older rules and drafts before applying the result limit', () => {
  const drafts = Array.from({ length: 6 }, (_, i) => doc(`proposal-${i}.md`, 'discussing'));
  const current = doc('adopted.md', 'settled');
  const old = { ...doc('previous.md', 'settled'), replaced_by: { path: current.path, title: current.title } };
  const items = [old, ...drafts, doc('unrelated.md', 'settled', '環境設計'), current];
  assert.deepEqual(findShelfDocs(items, '角色 設計').slice(0, 3), [current, old, drafts[0]]);
  assert.deepEqual(findShelfDocs(items, '角色', true), [current, old]);
  assert.deepEqual(findShelfDocs(items, 'proposal', true), []);
  assert.deepEqual(findShelfDocs(items, 'proposal'), drafts);
});

test('returning from a settled search preserves the search rather than opening the all-documents list', () => {
  assert.equal(isDocHome(readDocLocation(new URLSearchParams({ q: '角色', maturity: 'settled' }))), true);
  assert.equal(isDocHome(readDocLocation(new URLSearchParams({ all: '1', maturity: 'settled' }))), false);
});
