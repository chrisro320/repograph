import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiState } from '../src/api/cache';
import { api } from '../src/api/fetch';
import { advanceGitLanes } from '../src/api/gitLanes';
import { commitOf, mockLog } from '../src/api/mock/gitHistory';
import { commitGraph } from '../src/features/git/CommitGraph';
import { gitHref, HISTORY_LIMIT, logQuery, readGitLocation } from '../src/features/git/gitRoutes';
import { parseHash } from '../src/routes';

test('a merge spans pages with the same lane positions, edges and colors as an uninterrupted walk', () => {
  const split = 6;
  const first = mockLog({ scope: 'all', limit: split });
  const second = mockLog({ scope: 'all', limit: split, skip: split });
  assert.equal(first.has_more, true);
  assert.equal(second.has_more, false);
  assert.equal(first.commits[0].parents.length, 2);
  assert.deepEqual(second.lanes, [second.commits[0].sha, second.commits[1].sha]);
  const full = mockLog({ scope: 'all' });
  assert.deepEqual(full.commits, [...first.commits, ...second.commits]);
  const render = (data: typeof full) => commitGraph(data)!.map(row => renderToStaticMarkup(row.node));
  assert.deepEqual(render(full), [...render(first), ...render(second)]);
  const start = render(first)[0];
  assert.match(start, /data-git-parent-lane="0"/);
  assert.match(start, /data-git-parent-lane="1"/);
  const join = render(second)[1];
  assert.match(join, /data-git-lane="1"/);
  assert.match(join, /data-git-parent-lane="0"/);
  assert.match(join, /data-git-parent-lane="0"[^>]* Q8 32 8 38"/);
  assert.doesNotMatch(render(full).at(-1)!, /data-git-parent-lane/);
  assert.deepEqual(first.lanes, []);
  for (const commit of full.commits) assert.deepEqual(commitOf(commit.sha).parents, commit.parents);
});

test('single histories keep one lane and merges use hollow nodes with rounded, lane-colored edges', () => {
  const single = commitGraph(mockLog())!;
  assert.ok(single.length > 1);
  assert.ok(single.every(row => row.lane === 0 && row.color === single[0].color));
  for (const row of single) {
    const svg = renderToStaticMarkup(row.node);
    assert.match(svg, /data-git-lane="0"/);
    assert.match(svg, /data-git-node="commit"/);
    assert.match(svg, /stroke="var\(--syntax-function\)" fill="var\(--syntax-function\)"/);
    assert.doesNotMatch(svg, /data-git-parent-lane="[1-9]/);
  }
  const graph = commitGraph(mockLog({ scope: 'all' }))!;
  const merge = renderToStaticMarkup(graph[0].node);
  assert.match(merge, /data-git-node="merge"/);
  assert.match(merge, /fill="var\(--surface-solid\)"/);
  assert.match(merge, /stroke-linecap="round"/);
  assert.match(merge, / Q\d+ 32 \d+ 38 V64/);
  assert.equal((merge.match(/<circle/g) ?? []).length, 1);
  for (const row of graph) {
    const svg = renderToStaticMarkup(row.node);
    assert.ok(svg.includes(`stroke="${row.color}"`));
    assert.ok(svg.includes(`data-git-lane="${row.lane}"`));
  }
});

test('new lanes revealed on later pages keep existing lane positions and edge colors', () => {
  const base = mockLog();
  const template = base.commits[0];
  const commits = [
    { ...template, sha: 'a', parents: ['b'] },
    { ...template, sha: 'b', parents: ['c', 'e'] },
    { ...template, sha: 'c', parents: ['d'] },
    { ...template, sha: 'e', parents: ['d'] },
    { ...template, sha: 'd', parents: [] },
  ];
  const lanes: (string | null)[] = [];
  advanceGitLanes(lanes, commits[0]);
  const full = commitGraph({ ...base, commits, lanes: [] })!;
  const first = commitGraph({ ...base, commits: commits.slice(0, 1), lanes: [] })!;
  const rest = commitGraph({ ...base, commits: commits.slice(1), lanes })!;
  for (const [index, row] of [...first, ...rest].entries()) {
    assert.equal(row.lane, full[index].lane);
    assert.equal(row.color, full[index].color);
    const svg = renderToStaticMarkup(row.node);
    const whole = renderToStaticMarkup(full[index].node);
    assert.equal(svg.match(/<circle[^>]+/i)?.[0], whole.match(/<circle[^>]+/i)?.[0]);
    assert.deepEqual([...svg.matchAll(/<path[^>]+/g)].map(match => match[0]), [...whole.matchAll(/<path[^>]+/g)].map(match => match[0]));
  }
});

test('lane SVGs overlap fractional row boundaries without intercepting nearby rows', () => {
  const css = readFileSync(new URL('../src/features/git/git.css', import.meta.url), 'utf8');
  const rule = css.match(/\.git-view \.git-lanes > svg\s*\{([^}]+)\}/)?.[1];
  assert.ok(rule);
  assert.match(rule, /inset-block-start:\s*-2px/);
  assert.match(rule, /block-size:\s*calc\(100% \+ 4px\)/);
  assert.match(rule, /pointer-events:\s*none/);
});

test('history appends bounded requests with verified overlap, preserving scope, graph, cache and search', async () => {
  const requests: unknown[] = [];
  const state = createApiState({ ...api, gitLog: async query => { requests.push(query); return mockLog(query); } });
  for (const q of ['', 'review']) {
    const query = { scope: 'all', q, skip: 0, limit: q ? 1 : 6 };
    const full = mockLog({ scope: 'all', q });
    await state.loadHistory(query);
    const observer = state.history(query);
    const first = observer.getCurrentResult();
    assert.ok(first.hasNextPage);
    const next = await observer.fetchNextPage();
    assert.deepEqual(requests.at(-1), { ...query, skip: query.limit - 1, limit: query.limit + 1 });
    assert.equal(next.data?.pages[0], first.data?.pages[0]);
    while (observer.getCurrentResult().hasNextPage) {
      const result = await observer.fetchNextPage({ throwOnError: true });
      assert.ok(result.data!.pages.length <= full.commits.length);
    }
    const pages = observer.getCurrentResult().data!.pages;
    assert.deepEqual(pages.flatMap(page => page.commits), full.commits);
    assert.deepEqual(pages[0].lanes, full.lanes);
    assert.deepEqual(state.history(query).getCurrentResult().data?.pages, pages);
  }
});

test('a moved Git boundary cannot silently splice in repeated or missing commits', async () => {
  let moved = false;
  const state = createApiState({ ...api, gitLog: async query =>
    mockLog({ ...query, skip: (query?.skip ?? 0) + Number(moved) }) });
  const observer = state.history({ scope: 'all', skip: 1, limit: 3 });
  const start = await observer.refetch();
  moved = true;
  const failed = await observer.fetchNextPage();
  assert.ok(failed.isFetchNextPageError);
  assert.deepEqual(failed.data, start.data);
  const reloaded = await observer.refetch();
  assert.notDeepEqual(reloaded.data, start.data);
  assert.equal((await observer.fetchNextPage()).data?.pages.length, 2);
});

test('lane holes are reused without connecting independent roots or changing live colors', () => {
  const lanes: (string | null)[] = [];
  const draw = (sha: string, ...parents: string[]) => advanceGitLanes(lanes, { sha, parents });
  assert.deepEqual(draw('merge', 'one', 'two', 'three').parents, [0, 1, 2]);
  assert.deepEqual(draw('two'), { lane: 1, incoming: true, through: [0, 2], parents: [] });
  assert.deepEqual(lanes, ['one', null, 'three']);
  assert.deepEqual(draw('unrelated'), { lane: 1, incoming: false, through: [0, 2], parents: [] });
  assert.deepEqual(draw('three', 'one').parents, [0]);
  assert.deepEqual(lanes, ['one']);
  draw('one');
  assert.deepEqual(lanes, []);
});

test('scoped search matches message, author or ID before skip, and filtered history never draws external edges', () => {
  const local = mockLog({ scope: 'refs/heads/main' });
  assert.deepEqual(local, mockLog());
  assert.throws(() => mockLog({ scope: '--all' }));
  const remote = mockLog({ scope: 'refs/remotes/origin/review' });
  assert.ok(remote.commits.length < local.commits.length);
  const reviewed = remote.commits[0];
  assert.equal(mockLog({ scope: 'all', q: 'APPROVED THE EXISTING' }).commits[0].sha, reviewed.sha);
  assert.equal(mockLog({ scope: 'all', q: reviewed.short.toUpperCase() }).commits[0].sha, reviewed.sha);
  assert.deepEqual(mockLog({ q: reviewed.short }).commits, []);
  const query = { scope: 'all', q: 'review' };
  const first = mockLog({ ...query, limit: 1 });
  const later = mockLog({ ...query, skip: 1 });
  assert.equal(first.has_more, true);
  assert.deepEqual(mockLog(query).commits, [...first.commits, ...later.commits]);
  assert.equal(commitGraph(later), null);
  const byPath = mockLog({ path: 'viewer/src/main.ts', q: reviewed.author });
  assert.ok(byPath.commits.length > 0);
  assert.ok(byPath.commits.every(row => row.sample_paths.length === 1 && row.sample_paths[0] === 'viewer/src/main.ts'));
  assert.equal(commitGraph(mockLog({ path: 'viewer' })), null);
});

test('history URLs and cached reads distinguish branch, query and page through file detail navigation', async () => {
  const base = { scope: 'refs/heads/版本+#1', q: '檢查 #1 & #2', skip: HISTORY_LIMIT };
  const route = readGitLocation(parseHash(gitHref({ ...base, rev: 'abc1234', path: 'viewer/main.ts', part: 2 })).params);
  assert.deepEqual(logQuery(route), { ...base, limit: HISTORY_LIMIT });
  const back = readGitLocation(parseHash(gitHref(base)).params);
  assert.equal(back.rev, null);
  assert.deepEqual(logQuery(back), logQuery(route));
  const reads: unknown[] = [];
  const state = createApiState({ ...api, gitLog: async query => { reads.push(query); return mockLog(query); } });
  for (const options of [{}, { scope: 'all' }, { scope: 'all', skip: 6 }, { scope: 'all', q: 'review' }, { scope: 'all' }]) {
    await state.loadRead('gitLog', [logQuery({ ...back, scope: 'current', skip: 0, q: '', ...options })]);
  }
  assert.equal(reads.length, 4);
});
