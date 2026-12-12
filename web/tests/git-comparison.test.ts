import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChangeEntry, FileDiff } from '@contract';
import { BinaryDiff } from '../src/features/git/BinaryDiff';
import { FileList } from '../src/features/git/FileList';
import { sideUrl, worktreeGroups } from '../src/features/git/changes';
import { gitHref, HISTORY_LIMIT, readGitLocation } from '../src/features/git/gitRoutes';
import { parseHash } from '../src/routes';
import { checkDiffPreview, contourCommit, contourPath } from './demoFixture';

const route = (hash: string) => readGitLocation(parseHash(hash).params);
const working = route('#/git?worktree=1');

test('each descriptor chooses its own URL helper, revision and path; null calls neither helper', () => {
  const calls: string[][] = [];
  const urls = { fileUrl(path: string) { calls.push(['file', path]); return 'file'; },
    blobUrl(rev: string, path: string) { calls.push(['blob', rev, path]); return 'blob'; } };
  assert.equal(sideUrl(null, urls), null);
  assert.equal(sideUrl({ rev: 'HEAD', path: '舊/a #?.png' }, urls), 'blob');
  assert.equal(sideUrl({ rev: 'WORKTREE', path: '新/b #?.png' }, urls), 'file');
  assert.equal(sideUrl({ rev: 'abcd1234', path: '歷史/c.png' }, urls), 'blob');
  assert.deepEqual(calls, [['blob', 'HEAD', '舊/a #?.png'], ['file', '新/b #?.png'], ['blob', 'abcd1234', '歷史/c.png']]);
});

test('historical and dirty-worktree comparisons read four real images from their descriptors', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=git-worktree') });
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  const { sha } = contourCommit;
  const first = await api.gitLog({ limit: HISTORY_LIMIT, skip: 0 });
  assert.equal(first.has_more, true);
  const second = await api.gitLog({ limit: HISTORY_LIMIT, skip: HISTORY_LIMIT });
  assert.ok(second.commits.some(commit => commit.sha === sha));
  const historical = await api.gitDiff(contourPath, sha);
  const [{ path: workingPath, staged }] = (await api.gitStatus()).changes;
  assert.equal(staged, false);
  const current = await api.gitDiff(workingPath, 'WORKTREE');
  assert.equal(workingPath, 'reference/pier-chart.png');
  assert.equal(current.before?.rev, 'HEAD');
  assert.equal(current.after?.rev, 'WORKTREE');
  assert.equal(historical.before?.rev, contourCommit.parents[0]);
  assert.equal(historical.after?.rev, sha);
  for (const diff of [historical, current]) {
    const before = sideUrl(diff.before, api), after = sideUrl(diff.after, api);
    assert.ok(before && after && before !== after);
    assert.ok(diff.before && diff.after);
    const old = checkDiffPreview(before, diff.before.rev, diff.before.path);
    const next = checkDiffPreview(after, diff.after.rev, diff.after.path);
    assert.ok(!old.equals(next));
  }
});

test('added and deleted images name the one available version; binary files can be downloaded on both sides', () => {
  const diff: FileDiff = { path: 'new.png', rev: 'WORKTREE', kind: 'image', binary: true, diff: '', truncated: false,
    before: { rev: 'HEAD', path: 'old.png' }, after: { rev: 'WORKTREE', path: 'new.png' } };
  const render = (value: FileDiff) => renderToStaticMarkup(createElement(BinaryDiff, { diff: value }));
  for (const absent of ['before', 'after'] as const) {
    const html = render({ ...diff, [absent]: null });
    assert.match(html, absent === 'before' ? /新增的圖片/ : /刪除前的圖片/);
    assert.ok(!html.includes(`data-git="download-${absent}"`));
    assert.match(html, /此版本沒有這個檔案/);
  }
  const neither = render({ ...diff, before: null, after: null });
  assert.match(neither, /沒有可檢視的版本/);
  assert.doesNotMatch(neither, /<img|download=|type="range"/);
  const binary = render({ ...diff, kind: 'model' });
  assert.match(binary, /data-git="download-before"/);
  assert.match(binary, /data-git="download-after"/);
  assert.doesNotMatch(binary, /<img|type="range"/);
});

test('file links round-trip exact paths, revision and skip; worktree entries retain their groups and rename source', () => {
  const path = 'art/新增 #?&.png';
  const selected = { ...working, rev: '9f5dbb6', path, skip: HISTORY_LIMIT, part: 3, filePage: 2, imagesOnly: true };
  assert.deepEqual(route(gitHref(selected)), selected);
  assert.equal(route(gitHref({ rev: 'unmapped' })).rev, 'unmapped');
  assert.equal(route('#/git?skip=3.5').skip, 0);
  assert.deepEqual(route(gitHref(working)), working);
  const base: ChangeEntry = { path, kind: 'image', staged: true, old_path: 'art/舊名稱.png', status: 'renamed' };
  const groups = worktreeGroups([base, { ...base, path: 'b.png', old_path: null, staged: false, status: 'deleted' },
    { ...base, path: 'c.png', old_path: null, staged: false, status: 'untracked' }]);
  assert.deepEqual(groups.map(g => g.files.map(f => f.path)), [[path], ['b.png'], ['c.png']]);
  const html = renderToStaticMarkup(createElement(FileList, { groups, route: working, selected: path }));
  assert.match(html, /aria-current="page"/);
  assert.match(html, /art\/舊名稱\.png/);
  assert.match(html, /重新命名/);
  assert.match(html, /已選入下次提交/); assert.match(html, /尚未加入版本記錄的新檔/);
});

test('current, historical and staged-deleted paths never share a file-copy target', () => {
  const path = 'art/restored.png';
  const entry: ChangeEntry = { path, kind: 'image', staged: true, old_path: null, status: 'deleted' };
  const groups = worktreeGroups([entry, { ...entry, staged: false, status: 'untracked' }]);
  const render = (rev: string) => renderToStaticMarkup(createElement(FileList, { groups, route: { ...working, rev }, selected: path }));
  const html = render('WORKTREE');
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /data-copy-path="art\/restored.png" href="#\/git/);
  assert.match(html, /data-file-path="art\/restored.png" href="#\/tree/);
  assert.doesNotMatch(render('abc123'), /data-file-path=/);
});
