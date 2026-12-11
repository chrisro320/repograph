import assert from 'node:assert/strict';
import test from 'node:test';
import { worktreePreview } from '../mock/snapshot/git';
import { checkDiffPreview, checkPreview } from './demoFixture';

test('fixture branch shows one unstaged map edit, with a real HEAD blob and a different working file', async t => {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://mock/?mockScenario=git-worktree&mockReadOnly=1') });
  const { api } = await import('../src/api/mock');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3000);

  const summary = await api.gitSummary();
  assert.equal(summary.branch, 'fixture/git-worktree');
  assert.equal(summary.changed, 1);
  assert.equal(summary.untracked, 0);
  assert.ok(summary.head);
  assert.equal((await api.gitLog({ limit: 1 })).commits[0].sha, summary.head.sha);
  assert.deepEqual((await api.overview()).git, summary);
  const path = 'reference/pier-chart.png';
  const status = await api.gitStatus();
  assert.deepEqual(status.changes, [{ path, old_path: null, status: 'modified', staged: false, kind: 'image' }]);

  const diff = await api.gitDiff(path);
  assert.deepEqual(await api.gitDiff(path, 'WORKTREE'), diff);
  assert.equal(diff.path, path);
  assert.equal(diff.rev, 'WORKTREE');
  assert.equal(diff.binary, true);
  assert.equal(diff.kind, 'image');
  assert.equal(diff.diff, '');
  assert.equal(diff.truncated, false);
  assert.deepEqual(diff.before, { rev: 'HEAD', path });
  assert.deepEqual(diff.after, { rev: 'WORKTREE', path });
  assert.ok(diff.before && diff.after);
  const before = api.blobUrl(diff.before.rev, diff.before.path);
  const after = api.fileUrl(diff.after.path);
  assert.equal(before, api.blobUrl(summary.head.sha, path));
  assert.equal(api.blobUrl(diff.after.rev, path), after);
  assert.notEqual(before, after);

  const original = checkDiffPreview(before, diff.before.rev, diff.before.path);
  const edited = checkDiffPreview(after, diff.after.rev, diff.after.path);
  assert.ok(!original.equals(edited));
  assert.ok(original.equals(checkPreview(`./assets-local/file/${path}.webp`, `file/${path}.webp`, path, 'image')));
  assert.ok(edited.equals(checkPreview(`./assets-local/file/${worktreePreview}.webp`, `file/${worktreePreview}.webp`, worktreePreview, 'image')));
});
