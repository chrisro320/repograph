import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forgetNavigation, rememberedHref, rememberNavigation, scopeNavigation } from '../src/app/navigationHistory';
import { href } from '../src/routes';

test('top navigation restores the last full gallery hash after visiting docs', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: saved.set.bind(saved) };
  const gallery = '#/assets?kind=model&category=props&sort=-size&q=blue%20tower&path=wall.glb';
  const doc = '#/docs?path=guide.md';

  rememberNavigation(gallery, storage);
  assert.equal(rememberedHref(href('docs'), storage), href('docs'));
  rememberNavigation(doc, storage);
  assert.equal(rememberedHref(href('assets'), storage), gallery);
  assert.equal(rememberedHref(href('docs'), storage), doc);

  rememberNavigation(href('assets'), storage);
  assert.equal(rememberedHref(href('assets'), storage), href('assets'));
});

test('each unit type remembers its own hash and never restores another panel or type', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: saved.set.bind(saved) };
  const albums = href('units', { type: 'albums' });
  const visits = href('units', { type: 'visits' });

  rememberNavigation(`${albums}&id=coast`, storage);
  rememberNavigation(`${visits}&id=summer`, storage);
  assert.equal(rememberedHref(albums, storage), `${albums}&id=coast`);
  assert.equal(rememberedHref(visits, storage), `${visits}&id=summer`);
  assert.equal(rememberedHref(albums, { getItem: () => visits }), albums);
  assert.equal(rememberedHref(albums, { getItem: () => href('docs') }), albums);
  assert.equal(rememberedHref(href('overview'), { getItem: () => '#/not-a-view?selected=wrong' }), href('overview'));
});

test('the project structure menu restores the tree rather than following the last deep link again', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: saved.set.bind(saved) };
  const entry = href('tree');
  const link = href('tree', { path: 'docs/guide.md', zone: 'manual', heading: 'layout', noise: 1 });
  rememberNavigation(link, storage);
  assert.equal(rememberedHref(entry, storage), href('tree', { noise: 1 }));
  assert.equal(rememberedHref(entry, { getItem: () => link }), href('tree', { noise: 1 }));
  rememberNavigation(href('tree', { path: 'docs' }), storage);
  assert.equal(rememberedHref(entry, storage), entry);
});

test('unavailable session storage leaves the navigation usable', () => {
  const storage = {
    getItem() { throw new Error('storage disabled'); },
    setItem() { throw new Error('storage disabled'); },
  };
  rememberNavigation('#/assets?kind=model', storage);
  assert.equal(rememberedHref(href('assets'), storage), href('assets'));
});

test('each project keeps its own deep links, so switching projects lands on the section itself', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: saved.set.bind(saved), removeItem: (key: string) => { saved.delete(key); } };
  const tasks = href('units', { type: 'task' });
  const commit = `${href('git')}?rev=6bfe47c`;
  scopeNavigation('/projects/one');
  rememberNavigation(`${tasks}&id=12-05-loop`, storage);
  rememberNavigation(commit, storage);
  scopeNavigation('/projects/two');
  assert.equal(rememberedHref(tasks, storage), tasks);
  assert.equal(rememberedHref(href('git'), storage), href('git'));
  scopeNavigation('/projects/one');
  assert.equal(rememberedHref(tasks, storage), `${tasks}&id=12-05-loop`);
  assert.equal(rememberedHref(href('git'), storage), commit);
  forgetNavigation(href('git'), storage);
  assert.equal(rememberedHref(href('git'), storage), href('git'));
  scopeNavigation('');
});
