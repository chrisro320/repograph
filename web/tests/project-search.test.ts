import { strict as assert } from 'node:assert';
import test from 'node:test';
import { search } from '../src/api/mock/search';
import { partialSearchQuery, searchTerms } from '../src/api/searchTerms';
import { isSearchQuestion, rerankCandidates, searchGroups } from '../src/app/searchGroups';
import type { SearchGroup } from '../src/app/searchGroups';
import { parseHash } from '../src/routes/index';

const path = '路徑/a & b#.txt';
test('file, declaration and text choices reveal the right path and source line', () => {
  const [files, symbols, text] = searchGroups({ match: 'literal', partial: false, files: [{ path, hidden: true }], symbols: [
    { path, name: '方位', scope: '羅盤', kind: null, line: 8, origin: { plugin_id: 'scope-reader', revision: '1' } },
  ], text: [
    { path, line: 4, column: 3, snippet: '🧭方位', ranges: [[2, 4]], excerpt: null },
    { path, line: 2, column: 1, snippet: '方位', ranges: [[0, 2]], excerpt: 'second-reader' },
  ] });
  assert.deepEqual([files.label, symbols.label, text.label], ['檔案', '宣告', '內容']);
  assert.match(files.hits[0].detail, /隱藏 ·/);
  assert.match(symbols.hits[0].detail, /羅盤.*scope-reader/);
  const choices = [files.hits[0], symbols.hits[0], ...text.hits].map(h => parseHash(h.to));
  assert.ok(choices.every(choice => choice.view === 'tree'));
  assert.deepEqual(choices.map(choice => Object.fromEntries(choice.params)), [
    { path }, { path, line: '8' }, { path, line: '4' }, { path, line: '2', excerpt: 'second-reader' },
  ]);
});

test('only question-like searches qualify for model sorting', () => {
  for (const question of ['專案可以搬家？ ', '同步?', '檔案在哪裡', '為什麼檔案不見了', '如何復原', '是否已有新版', '這份資料呢', ' How do I move a file ', 'which folder']) {
    assert.equal(isSearchQuestion(question), true, question);
  }
  for (const query of ['', '角色設定', 'whoever.rs', 'somewhere.txt', 'application?draft']) {
    assert.equal(isSearchQuestion(query), false, query);
  }
});

test('rerank takes at most 30 file-backed rows in display order with distinct keys for the same file', () => {
  const [files, symbols, text] = searchGroups({ match: 'literal', partial: false, files: [{ path, hidden: false }], symbols: [
    { path, name: '方位', scope: null, kind: null, line: 8, origin: { plugin_id: 'reader', revision: '1' } },
  ], text: Array.from({ length: 35 }, (_, i) => ({ path, line: i + 10, column: 1, snippet: '方位', ranges: [], excerpt: null })) });
  const extra: SearchGroup = { ...files, hits: [
    { name: '指令', detail: '', run() {} },
    { name: '查看全部', detail: '', to: '#docs' },
    { name: '手冊', detail: '', to: '#docs?path=guide.md', file: { path: 'guide.md', line: null } },
  ] };
  const candidates = rerankCandidates([files, extra, symbols, text]).map(row => row.input);
  assert.deepEqual(candidates, [
    { key: '0', path, line: null },
    { key: '1', path: 'guide.md', line: null },
    { key: '2', path, line: 8 },
    ...Array.from({ length: 27 }, (_, i) => ({ key: String(i + 3), path, line: i + 10 })),
  ]);
});

test('a natural question with no literal matches automatically has a partial query and rankable results', async () => {
  const query = '潮間帶踏查怎麼做？';
  const literal = searchGroups(await search({ q: query, limit: 6 }));
  assert.equal(isSearchQuestion(query), true);
  assert.equal(literal.some(group => group.hits.length > 0), false);
  const fallback = partialSearchQuery(query, false);
  assert.ok(fallback);
  const result = await search(fallback);
  assert.equal(result.match, 'terms');
  const candidates = rerankCandidates(searchGroups(result));
  assert.ok(candidates.length >= 2);
  assert.ok(result.text.some(hit => hit.ranges.some(([start, end]) => /潮間帶|踏查/.test(hit.snippet.slice(start, end)))));
});

test('fallback does not replace any literal result or repeat a single search term', () => {
  assert.equal(partialSearchQuery('素材分類怎麼做？', true), null);
  assert.equal(partialSearchQuery('分類 分類', false), null);
  assert.deepEqual(searchTerms('🧭素材分類API2 查分類 かな カナ 한글 ΑΒ A １'), [
    '素材', '材分', '分類', '素材分類', 'api2', '查分', '查分類', 'かな', 'カナ', '한글', 'αβ',
  ]);
});
