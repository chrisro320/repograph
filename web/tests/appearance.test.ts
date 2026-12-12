import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { settings } from '../src/i18n/messages/zh-TW/settings';

const bootstrap = readFileSync(new URL('../theme.js', import.meta.url), 'utf8');

function firstPaint(getItem: (key: string) => string | null, dark: boolean) {
  const dataset: Record<string, string> = {};
  runInNewContext(bootstrap, {
    document: { documentElement: { dataset } },
    localStorage: { getItem },
    matchMedia: () => ({ matches: dark }),
  });
  return dataset;
}

test('every accent is restored before rendering, independently of light or dark mode', () => {
  for (const accent of Object.keys(settings.accents)) {
    for (const theme of ['paper', 'stone']) {
      const values: Record<string, string> = { 'repograph.accent': accent, 'repograph.theme': theme };
      assert.deepEqual(firstPaint(key => values[key] ?? null, theme === 'paper'), { accent, theme });
    }
  }
});

test('missing, unknown and inaccessible preferences fall back to coral and the system theme', () => {
  assert.deepEqual(firstPaint(() => null, false), { accent: 'coral', theme: 'paper' });
  assert.deepEqual(firstPaint(() => 'unknown', true), { accent: 'coral', theme: 'stone' });
  assert.deepEqual(firstPaint(() => { throw new Error('blocked'); }, false), { accent: 'coral', theme: 'paper' });
});
