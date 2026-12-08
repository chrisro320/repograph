import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BundledPlugin } from '@contract';
import { BundledChoice, PluginDetail } from '../src/features/settings/PluginDetail';

const item: BundledPlugin = { id: 'reader', name: '範例閱讀器', description: '讀取表格', path: '/bundles/reader', version: '2.1',
  permissions: [{ kind: 'read', target: 'project_readonly', purpose: '整理欄位' }], status: 'not_installed' };
const noWrite = () => assert.fail('Rendering cannot install or enable a package');

test('bundled quick picks disclose purpose and permissions, distinguishing replacement from installation', () => {
  const render = (status: BundledPlugin['status'], locked = false) => renderToStaticMarkup(createElement(BundledChoice, { item: { ...item, status }, locked, install: noWrite }));
  const offered = render('not_installed');
  for (const text of ['範例閱讀器', '2.1', '讀取表格', 'project_readonly', '整理欄位']) assert.ok(offered.includes(text));
  assert.match(offered, /<button[^>]*type="button"[^>]*>安裝<\/button>/);
  assert.match(render('different_version'), /已安裝其他版本[^]*改裝內附版本/);
  assert.match(render('installed'), /<button[^>]*disabled=""[^>]*>已安裝此版本/);
  assert.match(render('not_installed', true), /<button[^>]*disabled=""/);
});

test('a missing recommendation with a shipped package offers installation instead of directing the person to its author', () => {
  const render = (bundled?: BundledPlugin) => renderToStaticMarkup(createElement(PluginDetail, { bundled, missing: item.id, locked: false,
    install: noWrite, installBundle: noWrite, remove: noWrite, rollback: noWrite, enable: noWrite, chooseProgram: noWrite, clearProgram: noWrite }));
  assert.match(render(item), /<button[^>]*>安裝內附版本<\/button>/);
  assert.doesNotMatch(render(item), /請向作者取得/);
  assert.match(render(), /請向作者取得/);
  assert.doesNotMatch(render(), /安裝內附版本/);
});
