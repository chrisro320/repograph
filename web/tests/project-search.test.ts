import { strict as assert } from 'node:assert';
import test from 'node:test';
import { searchGroups } from '../src/app/searchGroups';
import { parseHash } from '../src/routes/index';

const path = '路徑/a & b#.txt';
test('file, declaration and text choices reveal the right path and source line', () => {
  const [files, symbols, text] = searchGroups({ partial: false, files: [{ path, hidden: true }], symbols: [
    { path, name: '方位', scope: '羅盤', kind: null, line: 8, origin: { plugin_id: 'scope-reader', revision: '1' } },
  ], text: [
    { path, line: 4, column: 3, snippet: '🧭方位', ranges: [[2, 4]], excerpt: null },
    { path, line: 2, column: 1, snippet: '方位', ranges: [[0, 2]], excerpt: 'second-reader' },
  ] });
  assert.deepEqual([files.label, symbols.label, text.label], ['檔案', '宣告', '內容']);
  assert.match(files.hits[0].detail, /平常隱藏/);
  assert.match(symbols.hits[0].detail, /羅盤.*scope-reader/);
  const choices = [files.hits[0], symbols.hits[0], ...text.hits].map(h => parseHash(h.to));
  assert.ok(choices.every(choice => choice.view === 'tree'));
  assert.deepEqual(choices.map(choice => Object.fromEntries(choice.params)), [
    { path }, { path, line: '8' }, { path, line: '4' }, { path, line: '2', excerpt: 'second-reader' },
  ]);
});
