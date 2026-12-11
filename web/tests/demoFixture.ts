import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { commits, worktreeDiff, worktreePreview } from '../mock/snapshot/git';

export const demoRoot = new URL('../../examples/demo-project/', import.meta.url);
export const contourPath = 'design/studies/contours-detail.png';
export const contourCommit = commits.find(commit => commit.files.some(file => file.path === contourPath && file.binary && file.status === 'modified'))!;
const previewRoot = new URL('../mock/media/', import.meta.url);
const previewsAvailable = existsSync(new URL(`assets-local/file/${worktreeDiff.path}.webp`, previewRoot));

export function demoSource(path: string) {
  return readFileSync(new URL(path.split('/').map(encodeURIComponent).join('/'), demoRoot));
}

export function checkPreview(url: string, output: string, source: string, kind: 'image' | 'model' | 'video' | 'audio') {
  const location = new URL(url, 'https://mock.invalid/');
  assert.equal(decodeURIComponent(location.pathname), `/assets-local/${output}`);
  const bytes = demoSource(source);
  if (kind === 'image') {
    assert.ok(bytes.toString('ascii', 1, 4) === 'PNG' || bytes.toString('ascii', 8, 12) === 'WEBP'
      || bytes[0] === 0xff && bytes[1] === 0xd8, source);
  } else {
    const signature = { model: 'glTF', video: 'ftyp', audio: 'WAVE' }[kind];
    assert.ok(bytes.includes(signature), source);
  }
  if (!previewsAvailable) return bytes;
  const generated = readFileSync(new URL(location.pathname.slice(1), previewRoot));
  if (output.endsWith('.webp')) assert.equal(generated.toString('ascii', 8, 12), 'WEBP', url);
  else assert.deepEqual(generated, bytes, url);
  return generated;
}

export function checkDiffPreview(url: string, rev: string, path: string) {
  const source = path === worktreeDiff.path && rev === 'WORKTREE' ? worktreePreview
    : path === contourPath && rev === contourCommit.parents[0] ? 'reference/contours-baseline.png' : path;
  const output = rev === 'WORKTREE' ? `file/${source}.webp` : `blob/${rev === 'HEAD' ? commits[0].sha : rev}/${path}.webp`;
  return checkPreview(url, output, source, 'image');
}
