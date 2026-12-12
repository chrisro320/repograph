import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ResizeHandle } from '../src/design/ui';
import { t } from '../src/i18n';

const props = { property: '--atlas-width', storageKey: 'test.resize', min: 180, max: 480, reserve: 560 } as const;

test('resize instructions are available to assistive technology without a hover title', () => {
  const label = t.shared.atlasDirectory.resizeCategories;
  const html = renderToStaticMarkup(createElement(ResizeHandle, { ...props, label }));
  assert.match(html, /role="separator"/);
  assert.ok(html.includes(`aria-label="${label}"`));
  assert.ok(html.includes(`aria-description="${t.design.resizeHint(label)}"`));
  assert.doesNotMatch(html, /\stitle=/);
});
