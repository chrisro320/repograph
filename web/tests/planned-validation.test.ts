import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plannedPath, plannedTitleError } from '../src/features/assets/plannedValidation';

test('pasted project paths are cleaned without changing folder and file names', () => {
  assert.equal(plannedPath('  .\\art\\hero.png  ').path, 'art/hero.png');
  assert.equal(plannedPath('././圖稿///./主角 草圖..png').path, '圖稿/主角 草圖..png');
  assert.equal(plannedPath('hero.png').path, 'hero.png');
});

test('blank titles and paths, and folder-only paths, cannot be submitted', () => {
  assert.match(plannedTitleError('　 ') ?? '', /需求標題/);
  assert.equal(plannedTitleError('　主角　'), undefined);
  for (const path of ['  ', './', './.']) assert.match(plannedPath(path).error ?? '', /存放位置/);
  for (const path of ['art/', 'art/.']) assert.match(plannedPath(path).error ?? '', /檔名/);
});

test('absolute and parent paths are rejected after separator cleanup', () => {
  for (const path of ['/art/hero.png', 'C:\\art\\hero.png', '\\\\storage\\art\\hero.png', './d://art/hero.png']) {
    assert.match(plannedPath(path).error ?? '', /完整磁碟路徑/, path);
  }
  for (const path of ['../hero.png', '.\\art\\..\\hero.png', 'art//..']) {
    assert.match(plannedPath(path).error ?? '', /上一層/, path);
  }
});
