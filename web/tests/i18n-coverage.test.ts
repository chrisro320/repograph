import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { catalogs } from '../src/i18n';
import type { Messages } from '../src/i18n';

const web = join(import.meta.dirname, '..');
const han = /\p{Script=Han}/u;

const exempt = [
  'src/i18n/messages/zh-TW/',
  'src/i18n/messages/zh-CN/',
  'src/i18n/locale.ts',
  'src/api/mock/',
  'src/api/mock.ts',
];

const languageAware: readonly { file: string; snippet: string }[] = [
  { file: 'src/app/searchGroups.ts', snippet: 'return /[?？]$|什麼|什么|哪|如何' },
  { file: 'src/design/tooltip.tsx', snippet: 'const keyHint = /' },
  { file: 'src/features/assets/DisputeReview.tsx', snippet: "=== '沒有合適的類別'" },
  { file: 'src/features/assets/Planned.tsx', snippet: "reason.message.startsWith('預計存放位置" },
  { file: 'src/features/assets/Planned.tsx', snippet: "reason.message.includes('標題')" },
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function hanLines(file: string) {
  return readFileSync(file, 'utf8').split('\n').flatMap((line, index) => han.test(line) ? [{ line: index + 1, text: line.trim() }] : []);
}

test('UI source outside locale catalogs has no hard-coded Chinese text', () => {
  const files = [join(web, 'index.html'), ...walk(join(web, 'src'))]
    .filter(file => /\.(tsx?|css|html)$/.test(file) && !/\.test\.[cm]?[jt]sx?$/.test(file));
  const leaks = files.flatMap(file => {
    const path = relative(web, file).replaceAll('\\', '/');
    if (exempt.some(prefix => path === prefix || path.startsWith(prefix))) return [];
    return hanLines(file)
      .filter(({ text }) => !languageAware.some(entry => entry.file === path && text.includes(entry.snippet)))
      .map(({ line, text }) => `${path}:${line}: ${text}`);
  });
  assert.deepEqual(leaks, []);
});

function strings(value: unknown, path: string, out: { path: string; text: string }[]) {
  if (typeof value === 'string') out.push({ path, text: value });
  else if (typeof value === 'function') {
    const sample = Array.from({ length: value.length }, () => 2);
    let result: unknown;
    try { result = value(...sample); } catch { result = undefined; }
    if (typeof result === 'string') out.push({ path, text: result });
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) strings(child, path ? `${path}.${key}` : key, out);
  }
  return out;
}

function shape(value: unknown): unknown {
  if (typeof value === 'function') return `fn/${value.length}`;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shape(child)]));
  return typeof value;
}

test('every locale has the same message keys and parameters', () => {
  const reference = shape(catalogs['zh-TW']);
  for (const locale of ['en', 'zh-CN'] as const) assert.deepEqual(shape(catalogs[locale]), reference, locale);
});

test('no message is empty', () => {
  for (const [locale, messages] of Object.entries(catalogs) as [string, Messages][]) {
    const empty = strings(messages, '', []).filter(entry => !entry.text.trim()).map(entry => `${locale}:${entry.path}`);
    assert.deepEqual(empty, []);
  }
});

test('English messages contain no Chinese', () => {
  const leaks = strings(catalogs.en, '', []).filter(entry => han.test(entry.text)).map(entry => `${entry.path}: ${entry.text}`);
  assert.deepEqual(leaks, []);
});

const traditionalOnly = /[們個這為與開關設選項類資畫錄圖號頁檔標籤題處啟儲讀寫刪載專際話說請讓還從進執認確樣單層級鍵盤顯齊對應變動務體經過時間會來將數據檢視雜舊種價優錯誤線連結鏈]/u;
const simplifiedOnly = /[们个这为与开关设选项类资画录图号页标签题处启储读写删载专际话说请让还从进执认确样单层级键盘显齐对应变动务体经过时间会来将数据检视杂旧种价优错误线连结链]/u;

test('Simplified Chinese messages use simplified characters', () => {
  const leaks = strings(catalogs['zh-CN'], '', []).filter(entry => traditionalOnly.test(entry.text)).map(entry => `${entry.path}: ${entry.text}`);
  assert.deepEqual(leaks, []);
});

test('Traditional Chinese messages use traditional characters', () => {
  const leaks = strings(catalogs['zh-TW'], '', []).filter(entry => simplifiedOnly.test(entry.text)).map(entry => `${entry.path}: ${entry.text}`);
  assert.deepEqual(leaks, []);
});

test('messages use the single-character ellipsis', () => {
  for (const [locale, messages] of Object.entries(catalogs) as [string, Messages][]) {
    const leaks = strings(messages, '', []).filter(entry => entry.text.includes('...')).map(entry => `${locale}:${entry.path}: ${entry.text}`);
    assert.deepEqual(leaks, []);
  }
});
