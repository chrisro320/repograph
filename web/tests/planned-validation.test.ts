import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plannedPath } from '../src/features/assets/plannedValidation';

test('pasted project paths are cleaned without changing folder and file names', () => {
  assert.equal(plannedPath('  .\\art\\hero.png  ').path, 'art/hero.png');
  assert.equal(plannedPath('././圖稿///./主角 草圖..png').path, '圖稿/主角 草圖..png');
  assert.equal(plannedPath('hero.png').path, 'hero.png');
});

test('blank and folder-only paths cannot be submitted', () => {
  for (const path of ['  ', './', './.']) assert.match(plannedPath(path).error ?? '', /存放位置/);
  for (const path of ['art/', 'art/.', '/work/repo/art/']) assert.match(plannedPath(path, '/work/repo').error ?? '', /檔名/);
});

test('project-local absolute paths become relative with a directory boundary', () => {
  assert.equal(plannedPath('/work/repo/art/hero.png', '/work/repo').path, 'art/hero.png');
  assert.equal(plannedPath('/work/repo/./art//hero.png', '/work/repo/').path, 'art/hero.png');
  assert.equal(plannedPath('//work/repo//hero.png', '/work/repo').path, 'hero.png');
  assert.equal(plannedPath('/art/hero.png', '/').path, 'art/hero.png');
  assert.equal(plannedPath('C:\\Work\\Repo\\art\\hero.png', 'c:/work/repo').path, 'art/hero.png');
  assert.equal(plannedPath('C:/art/hero.png', 'c:/').path, 'art/hero.png');
  assert.equal(plannedPath('\\\\server\\share\\repo\\hero.png', '\\\\SERVER\\share\\repo').path, 'hero.png');
  for (const [path, root] of [
    ['/work/repo-other/hero.png', '/work/repo'],
    ['/work/Repo/hero.png', '/work/repo'],
    ['D:\\work\\repo\\hero.png', 'C:\\work\\repo'],
    ['\\\\other\\share\\repo\\hero.png', '\\\\server\\share\\repo'],
    ['\\\\server\\other\\hero.png', '/server/share'],
  ]) assert.match(plannedPath(path, root).error ?? '', /專案內/, path);
  assert.match(plannedPath('/work/repo', '/work/repo').error ?? '', /檔名/);
});

test('absolute paths without a root, parent components, and NUL are rejected', () => {
  for (const path of ['/art/hero.png', 'C:\\art\\hero.png', '\\\\storage\\art\\hero.png', './d://art/hero.png']) {
    assert.match(plannedPath(path).error ?? '', /完整磁碟路徑/, path);
  }
  for (const path of ['../hero.png', '.\\art\\..\\hero.png', 'art//..', '/work/repo/../repo/hero.png']) {
    assert.match(plannedPath(path, '/work/repo').error ?? '', /上一層/, path);
  }
  assert.match(plannedPath('/work/repo/art/\0hero.png', '/work/repo').error ?? '', /無法使用/);
});
