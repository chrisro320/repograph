import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assets } from '../web/mock/snapshot/files.ts';
import { pagingAssets } from '../web/mock/snapshot/paging.ts';
import { cleanupAssets } from '../web/mock/snapshot/cleanup.ts';
import { commits, diffs, worktreeDiff, worktreePreview } from '../web/mock/snapshot/git.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../web/mock/media/assets-local');
const demo = resolve(here, '../examples/demo-project');
const red = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=', 'base64');
const blue = Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoCAAIAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==', 'base64');
const source = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}] }));
const json = Buffer.concat([source, Buffer.alloc((4 - source.length % 4) % 4, 0x20)]);
const header = Buffer.alloc(20);
header.write('glTF');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(20 + json.length, 8);
header.writeUInt32LE(json.length, 12);
header.write('JSON', 16);
const glb = Buffer.concat([header, json]);
let video;
let written = 0;
function save(path, bytes) {
  const dest = resolve(root, path);
  if (!dest.startsWith(root + sep)) throw new Error(`Invalid fixture path: ${path}`);
  if (existsSync(dest)) return;
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, bytes, { flag: 'wx' });
  written++;
}
function color(path) {
  return createHash('sha256').update(path).digest()[0] % 2 ? red : blue;
}
function original(path) {
  const file = resolve(demo, path);
  return file.startsWith(demo + sep) && existsSync(file) ? readFileSync(file) : null;
}
for (const asset of [...assets, ...pagingAssets, ...cleanupAssets]) {
  const path = `file/${asset.path}`;
  if (asset.kind === 'image') save(`${path}.webp`, asset.path === worktreeDiff.path ? red : asset.path === worktreePreview ? blue : color(path));
  else if (asset.kind === 'model') save(path, original(asset.path) ?? glb);
  else if (asset.kind === 'audio') {
    const bytes = original(asset.path);
    if (bytes) save(path, bytes);
  }
  else if (asset.kind === 'video') {
    save(path, original(asset.path) ?? (video ??= execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=16x16:d=0.2:r=5', '-frames:v', '1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])));
    save(`${path}.webp`, blue);
  }
}
save(`file/${worktreeDiff.path}.webp`, red);
save(`file/${worktreePreview}.webp`, blue);
save(`blob/${commits[0].sha}/${worktreeDiff.path}.webp`, red);
for (const diff of diffs.filter(diff => diff.kind === 'image' && diff.binary)) {
  if (diff.before) save(`blob/${diff.before.rev}/${diff.before.path}.webp`, red);
  if (diff.after) save(`blob/${diff.after.rev}/${diff.after.path}.webp`, blue);
}
console.log(`Created ${written} synthetic, decodable CI media fixtures`);
