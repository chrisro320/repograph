import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { fileTarget, linkTarget } from '../src/shared/fileTarget';
import { href } from '../src/routes';
import { copyText } from '../src/shared/contextMenuSupport';

const win = new Window({ url: 'http://127.0.0.1/#/tree' });
const doc = win.document;
const wrap = doc.createElement('div');
const path = 'a #/測試徑% +.txt';

before(() => {
  Object.assign(globalThis, { window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
    localStorage: win.localStorage, sessionStorage: win.sessionStorage });
  doc.body.append(wrap);
});
after(() => win.close());

test('only actual project navigation resolves to a file or folder', () => {
  assert.deepEqual(linkTarget(href('docs', { path, heading: 'intro' })), { kind: 'file', value: path });
  assert.deepEqual(linkTarget(href('assets', { quick: path, set: 's' })), { kind: 'file', value: path });
  assert.deepEqual(linkTarget(href('assets', { set: 's' })), { kind: 'set', value: 's' });
  assert.deepEqual(linkTarget(href('tree', { path })), { kind: 'tree', value: path });
  assert.deepEqual(linkTarget(href('units', { type: 'a', id: 'dir' })), { kind: 'folder', value: 'dir' });
  for (const hash of [href('settings'), href('docs', { shelf: 'a' }), href('assets', { category: path }), href('git', { path })]) assert.equal(linkTarget(hash), null);
});

test('nested files take precedence over containers without capturing unrelated controls', () => {
  wrap.innerHTML = '<div data-file-set="s"><i></i><button data-file-path="a.png"><span></span></button><button id="other"></button></div><div data-copy-path="gone"><a download href="old">old</a><b></b></div><code data-commit-id="abc"></code><aside class="app-sidebar"><a href="#/docs?path=old">Title</a></aside>';
  const target = (selector: string) => fileTarget(wrap.querySelector(selector) as unknown as Element)?.target;
  assert.deepEqual(target('span'), { kind: 'file', value: 'a.png' });
  assert.deepEqual(target('i'), { kind: 'set', value: 's' });
  assert.deepEqual(target('b'), { kind: 'path', value: 'gone' });
  assert.deepEqual(target('code'), { kind: 'commit', value: 'abc' });
  for (const selector of ['#other', '[download]', 'aside a']) assert.equal(target(selector), undefined);
});

test('file and relative-path clipboard formats stay separate, including rejected writes', async () => {
  const { copyCommands, onCopyResult, copyFiles } = await import('../src/shared/fileClipboard');
  const paths = [path, 'dir/b.jpg'];
  const results: boolean[] = [];
  const off = onCopyResult(result => results.push(result.ok));
  assert.deepEqual(copyCommands(paths).map(command => command.id), ['copy-path']);
  const calls: (string | string[])[] = [];
  const desktop = { ready() {}, copyText: async (value: string) => { calls.push(value); return true; }, copyFiles: async (files: string[]) => { calls.push(files); return true; } };
  Object.assign(window, { repographDesktop: desktop });
  const commands = copyCommands(paths);
  assert.deepEqual(commands.map(command => command.id), ['copy-file', 'copy-path']);
  assert.deepEqual(copyCommands(paths, false).map(command => command.id), ['copy-path']);
  await commands[1].select();
  await copyFiles(paths);
  assert.deepEqual(calls, [paths.join('\n'), paths]);
  desktop.copyFiles = async () => false;
  await copyFiles(paths);
  desktop.copyText = async () => { throw new Error('closed'); };
  await commands[1].select();
  assert.deepEqual(results, [true, true, false, false]);
  assert.equal(await copyText(''), false);
  off();
  Reflect.deleteProperty(window, 'repographDesktop');
});
