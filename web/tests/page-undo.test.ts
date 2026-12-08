import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeNavPlacement, undoNavPlacement } from '../src/app/navPreferences';
import type { NavSettings } from '../src/app/navPreferences';
import { createPageUndo } from '../src/shared/pageUndo';

test('Ctrl+Z after a nav unpin restores the pin before undoing an earlier repository change', () => {
  const target = new EventTarget();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  const shortcut = () => target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'z', ctrlKey: true }));
  try {
    const page = createPageUndo();
    const repo = Symbol(), nav = Symbol();
    let title = '新標題';
    const removeRepo = page.register(repo, { message: '已重新命名文件' }, true, () => { title = '原標題'; removeRepo(); });
    let settings: NavSettings = changeNavPlacement({ tree: 'primary' }, 'tree', '專案結構', 'tools');
    const removeNav = page.register(nav, settings.notice!, true, () => { settings = undoNavPlacement(settings); removeNav(); });
    assert.equal(page.snapshot().foreground, nav);
    assert.equal(shortcut(), false);
    assert.equal(settings.value.tree, 'primary');
    assert.equal(title, '新標題');
    assert.equal(page.snapshot().foreground, repo);
    assert.equal(shortcut(), false);
    assert.equal(title, '原標題');
    assert.equal(shortcut(), true);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('resuming a repository owner with its old receipt does not steal the visible nav undo', () => {
  const page = createPageUndo();
  const repo = Symbol(), nav = Symbol();
  const old = {};
  const called: string[] = [];
  const suspend = page.register(repo, old, true, () => called.push('repo'));
  page.register(nav, {}, true, () => called.push('nav'));
  suspend();
  page.register(repo, old, true, () => called.push('repo'));
  page.register(Symbol(), null, true, () => called.push('fallback'));
  assert.equal(page.snapshot().foreground, nav);
  page.undo();
  assert.deepEqual(called, ['nav']);
});
