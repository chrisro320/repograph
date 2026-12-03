import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FileDiff } from '@contract';
import { TextDiff } from '../src/features/git/TextDiff';
import { readGitLocation } from '../src/features/git/gitRoutes';
import { indexPatch, patchPage, PATCH_PAGE_SIZE } from '../src/features/git/patch';

test('CRLF headers, changed +++/--- text, no-newline markers and multiple hunks preserve both gutters', () => {
  const lines = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -5,2 +8,3 @@ fn', '---old', '\\ No newline at end of file',
    '+++new', ' keep\t ', '+', '@@ -21 +42 @@', '-before', '+after', '\\ No newline at end of file'];
  const patch = lines.join('\r\n') + '\r\n';
  const index = indexPatch(patch), page = patchPage(patch, index, 1);
  assert.deepEqual([index.total, index.additions, index.deletions], [lines.length, 3, 2]);
  assert.deepEqual(page.map(r => r.text), lines);
  assert.deepEqual(page.map(r => [r.kind, r.before, r.after]), [
    ['meta', null, null], ['meta', null, null], ['meta', null, null], ['hunk', null, null],
    ['remove', 5, null], ['meta', null, null], ['add', null, 8], ['context', 6, 9], ['add', null, 10],
    ['hunk', null, null], ['remove', 21, null], ['add', null, 42], ['meta', null, null],
  ]);
});

test('zero-length sides, missing terminal LF, header-only renames and empty patches do not invent changes', () => {
  assert.deepEqual(indexPatch(''), { checkpoints: [], total: 0, additions: 0, deletions: 0 });
  const rename = 'similarity index 100%\nrename from old\nrename to new\n';
  assert.deepEqual(patchPage(rename, indexPatch(rename), 1).map(l => l.kind), ['meta', 'meta', 'meta']);
  const patch = '@@ -0,0 +1 @@\n+\t中文  \n--- a/b\n+++ /dev/null\n@@ -12 +0,0 @@\n-';
  const i = indexPatch(patch), page = patchPage(patch, i, 1);
  assert.equal(i.total, 6); assert.equal(i.additions, 1); assert.equal(i.deletions, 1);
  assert.deepEqual(page[1], { kind: 'add', text: '+\t中文  ', before: null, after: 1 });
  assert.deepEqual(page.at(-1), { kind: 'remove', text: '-', before: 12, after: null });
  assert.deepEqual(patchPage(patch, i, 2), []);
});

test('a large unchanged hunk indexes compactly, pages into the middle with correct numbers, and mounts only 96 rows', () => {
  const count = PATCH_PAGE_SIZE * 120 + 5;
  const patch = `@@ -31,${count} +51,${count} @@\n` + ' context\n'.repeat(count);
  const index = indexPatch(patch), pages = Math.ceil((count + 1) / PATCH_PAGE_SIZE), part = 60;
  assert.equal(index.checkpoints.length, pages); assert.equal(index.total, count + 1);
  assert.equal(index.additions, 0); assert.equal(index.deletions, 0);
  const middle = patchPage(patch, index, part), offset = (part - 1) * PATCH_PAGE_SIZE - 1;
  assert.equal(middle.length, PATCH_PAGE_SIZE);
  assert.deepEqual(middle[0], { text: ' context', kind: 'context', before: 31 + offset, after: 51 + offset });
  assert.equal(patchPage(patch, index, pages).at(-1)?.after, 51 + count - 1);
  const diff: FileDiff = { path: 'long.txt', rev: 'cafe', kind: 'data', binary: false, before: { rev: 'beef', path: 'long.txt' },
    after: { rev: 'cafe', path: 'long.txt' }, diff: patch, truncated: true };
  const route = readGitLocation(new URLSearchParams(`sha=cafe&path=long.txt&part=${part}`));
  const html = renderToStaticMarkup(createElement(TextDiff, { diff, route }));
  assert.equal((html.match(/<tr data-line=/g) ?? []).length, PATCH_PAGE_SIZE);
  assert.match(html, /差異超過 1 MiB/);
  assert.match(html, />上一段</); assert.match(html, />下一段</);
});
