import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestError } from '../src/api/client';
import { errorDetails, errorMessage } from '../src/api/errors';

const cases: [string, unknown, RegExp][] = [
  ['unreachable service', new TypeError('Failed to fetch'), /無法連線.*確認網路和本機服務/],
  ['offline in Firefox', new TypeError('NetworkError when attempting to fetch resource.'), /無法連線/],
  ['network exception', new DOMException('Connection lost', 'NetworkError'), /無法連線/],
  ['request timeout', new DOMException('The operation timed out', 'TimeoutError'), /逾時.*再試/],
  ['gateway timeout', new RequestError(504, 'internal', 'Gateway Timeout'), /逾時.*再試/],
  ['interrupted request', new DOMException('The operation was aborted', 'AbortError'), /中斷.*再試/],
  ['missing item', new RequestError(404, 'internal', '404 Not Found'), /找不到.*確認位置/],
  ['stale data', new RequestError(409, 'conflict', 'catalog revision conflict; current revision: 0123456789abcdef'), /在別處變更.*重新讀取/],
  ['file changed while reading', new RequestError(409, 'conflict', 'art/hero.png changed during the read; retry'), /在別處變更.*重新讀取/],
  ['path outside the project', new RequestError(400, 'bad_path', 'unsafe repository path: "../secret.png"'), /不在專案範圍內.*專案裡的檔案/],
  ['unpreviewable file', new RequestError(415, 'bad_request', 'binary file has no text preview'), /無法在這裡預覽.*下載原檔/],
  ['malformed request', new RequestError(400, 'bad_request', 'invalid If-Match'), /不符合要求.*重新整理/],
  ['permission denied', new RequestError(403, 'internal', 'Forbidden'), /沒有權限.*確認專案權限/],
  ['read-only mode', new RequestError(403, 'read_only', 'writes disabled'), /唯讀模式.*無法變更/],
  ['unavailable server', new RequestError(503, 'internal', 'Service Unavailable'), /本機服務暫時無法處理.*稍候再試/],
  ['project scanning', new RequestError(503, 'scanning', 'index not ready'), /掃描專案.*稍候再試/],
  ['unavailable version history', new RequestError(501, 'git_unavailable', 'not a git repo'), /沒有可用的版本紀錄/],
  ['invalid response', new SyntaxError('Unexpected token < in JSON'), /資料無法讀取.*確認本機服務/],
  ['local TypeError', new TypeError('Cannot read properties of undefined'), /未能完成操作.*再試/],
  ['unknown error', { problem: 'no further information' }, /未能完成操作.*再試/],
];

for (const [label, error, message] of cases) {
  test(`shows practical advice for ${label}`, () => {
    const headline = errorMessage(error);
    assert.match(headline, message);
    assert.doesNotMatch(headline, /[A-Za-z\r\n]/);
  });
}

test('keeps concise localized messages instead of replacing them with status advice', () => {
  const messages = [
    new RequestError(404, 'not_found', '找不到 missing.md'),
    new RequestError(409, 'conflict', '沒有可復原的步驟。'),
    new RequestError(422, 'protected', '受保護：正式內容引用、審閱通過。'),
    new Error('專案掃描失敗。'),
    new RequestError(400, 'bad_request', '這個檔案已在這個素材組裡，不需要再加入。'),
    new RequestError(400, 'bad_request', '「art/a.png」重複列入；素材組至少需要兩個不同的檔案'),
    new RequestError(404, 'not_found', '找不到類別「props」，可能已被移動或刪除，請重新整理後再試。'),
  ];
  for (const error of messages) assert.equal(errorMessage(error), error.message);
});

test('keeps raw statuses and diagnostic text out of the headline', () => {
  const raw = '讀取失敗：{"path":"素材圖.png"}\n    at readFile (storage.js:2:3)';
  const error = new RequestError(500, 'internal', raw);
  const headline = errorMessage(error);
  assert.match(headline, /本機服務暫時無法處理/);
  assert.doesNotMatch(headline, /500|storage\.js|素材圖\.png|[\r\n]/);
  const details = errorDetails(error);
  assert.match(details, /500/);
  assert.ok(details.includes(raw));
  assert.match(errorDetails(new TypeError('Failed to fetch')), /TypeError: Failed to fetch/);
});

test('names the missing path or id the backend reports', () => {
  assert.equal(errorMessage(new RequestError(404, 'not_found', 'docs/missing.md')), '找不到「docs/missing.md」，可能已移動或刪除，請確認位置。');
  assert.equal(errorMessage(new RequestError(404, 'not_found', 'set-0123abcd')), '找不到「set-0123abcd」，可能已移動或刪除，請確認位置。');
  assert.match(errorMessage(new RequestError(404, 'not_found', 'unknown API endpoint')), /^找不到這個項目/);
});
