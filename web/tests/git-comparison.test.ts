import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChangeEntry, FileDiff } from '@contract';
import { BinaryDiff } from '../src/features/git/BinaryDiff';
import { FileList } from '../src/features/git/FileList';
import { sideUrl, worktreeGroups } from '../src/features/git/changes';
import { gitHref, HISTORY_LIMIT, readGitLocation } from '../src/features/git/gitRoutes';
import { parseHash } from '../src/routes';

const route = (hash: string) => readGitLocation(parseHash(hash).params);
const working = route('#/git?worktree=1&mode=wipe');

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
  // The mock transport selects its scenario at import time, from the URL set above.
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);
  const sha = '9f5dbb6427598899be2449f84a2d1e59da7b6314';
  const first = await api.gitLog({ limit: HISTORY_LIMIT, skip: 0 });
  assert.equal(first.has_more, true);
  const second = await api.gitLog({ limit: HISTORY_LIMIT, skip: HISTORY_LIMIT });
  assert.ok(second.commits.some(commit => commit.sha === sha));
  const path = '.tasks/11-25-ch1-playable-level/research/buildings-r3/forge-d/tower-holyfire-lv2-closeup.png';
  const historical = await api.gitDiff(path, sha);
  const [{ path: workingPath, staged }] = (await api.gitStatus()).changes;
  assert.equal(staged, false);
  const current = await api.gitDiff(workingPath, 'WORKTREE');
  assert.equal(workingPath, 'ref/wc3-zombie-island/map_blp.png');
  assert.equal(current.before?.rev, 'HEAD');
  assert.equal(current.after?.rev, 'WORKTREE');
  assert.equal(historical.before?.rev, '04b2ccdac3dd1afd5fb969d6040d22e409c21566');
  assert.equal(historical.after?.rev, sha);
  for (const diff of [historical, current]) {
    const before = sideUrl(diff.before, api), after = sideUrl(diff.after, api);
    assert.ok(before && after && before !== after);
    const root = new URL('../mock/media/', import.meta.url);
    const old = readFileSync(new URL(before, root)), next = readFileSync(new URL(after, root));
    assert.equal(old.toString('ascii', 8, 12), 'WEBP');
    assert.equal(next.toString('ascii', 8, 12), 'WEBP');
    assert.ok(!old.equals(next));
  }
});

test('image modes use a labelled native range only for a pair; absent sides have no image or download', () => {
  const diff: FileDiff = { path: 'new.png', rev: 'WORKTREE', kind: 'image', binary: true, diff: '', truncated: false,
    before: { rev: 'HEAD', path: 'old.png' }, after: { rev: 'WORKTREE', path: 'new.png' } };
  const render = (value: FileDiff, mode: 'split' | 'wipe' = 'wipe') => renderToStaticMarkup(createElement(BinaryDiff, { diff: value, route: { ...working, mode } }));
  const wipe = render(diff);
  assert.equal((wipe.match(/<img\b/g) ?? []).length, 2);
  assert.match(wipe, /data-git="slider"[^>]*type="range"/);
  assert.match(wipe, /aria-valuetext="變更前 50%，變更後 50%"/);
  const id = wipe.match(/<input id="([^"]+)"/u)?.[1];
  assert.ok(id && wipe.includes(`<label for="${id}">`));
  assert.match(wipe, /data-layout="wipe"/);
  assert.match(wipe, /old\.png/);
  assert.match(render(diff, 'split'), /data-layout="split"/);
  for (const absent of ['before', 'after'] as const) {
    const html = render({ ...diff, [absent]: null });
    assert.equal((html.match(/<img\b/g) ?? []).length, 1);
    assert.ok(!html.includes(`data-git="download-${absent}"`));
    assert.match(html, /此版本沒有這個檔案/);
    assert.doesNotMatch(html, /type="range"/);
    assert.match(html, /data-layout="single"/);
  }
  const neither = render({ ...diff, before: null, after: null });
  assert.match(neither, /沒有可檢視的版本/);
  assert.doesNotMatch(neither, /<img|download=|type="range"/);
  const binary = render({ ...diff, kind: 'model' });
  assert.match(binary, /二進位檔/);
  assert.match(binary, /data-git="download-before"/);
  assert.match(binary, /data-git="download-after"/);
  assert.doesNotMatch(binary, /<img|type="range"/);
});

test('file links round-trip exact paths, revision, skip and mode; worktree entries retain their groups and rename source', () => {
  const path = 'art/新增 #?&.png';
  const selected = { ...working, rev: '9f5dbb6', path, skip: HISTORY_LIMIT, part: 3, filePage: 2 };
  assert.deepEqual(route(gitHref(selected)), selected);
  assert.equal(route(gitHref({ rev: 'unmapped' })).rev, 'unmapped');
  assert.equal(route('#/git?skip=-3&mode=typo').mode, 'split');
  assert.equal(route('#/git?skip=3.5').skip, 0);
  assert.deepEqual(route(gitHref(working)), working);
  const base: ChangeEntry = { path, kind: 'image', staged: true, old_path: 'art/舊名稱.png', status: 'renamed' };
  const groups = worktreeGroups([base, { ...base, path: 'b.png', old_path: null, staged: false, status: 'deleted' },
    { ...base, path: 'c.png', old_path: null, staged: false, status: 'untracked' }]);
  assert.deepEqual(groups.map(g => [g.label, g.files.map(f => f.path)]), [['已暫存', [path]], ['未暫存', ['b.png']], ['未追蹤', ['c.png']]]);
  const html = renderToStaticMarkup(createElement(FileList, { groups, route: working, selected: path }));
  assert.match(html, /aria-current="page"/);
  assert.match(html, /art\/舊名稱\.png/);
  assert.match(html, /重新命名/);
  assert.match(html, /已暫存/); assert.match(html, /未暫存/); assert.match(html, /未追蹤/);
});
