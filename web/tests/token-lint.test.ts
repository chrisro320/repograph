import assert from 'node:assert/strict';
import { test } from 'node:test';
import css from '@eslint/css';
import tsParser from '@typescript-eslint/parser';
import { Linter } from 'eslint';
import { cssTokensRule, iconSizeRule, noActiveTransformRule } from '../lint/tokens.js';

const linter = new Linter();

function lintCss(declaration: string, filename = 'src/view.css') {
  return linter.verify(`.view { ${declaration}; }`, [{
    files: ['**/*.css'],
    language: 'css/css',
    languageOptions: { tolerant: true },
    plugins: { css, repograph: { rules: { 'css-tokens': cssTokensRule } } },
    rules: { 'repograph/css-tokens': 'error' },
  }], { filename });
}

function lintJsx(code: string, filename = 'src/View.tsx') {
  return linter.verify(code, [{
    files: ['**/*.{jsx,tsx}'],
    languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { repograph: { rules: { 'icon-size': iconSizeRule } } },
    rules: { 'repograph/icon-size': 'error' },
  }], { filename });
}

test('CSS permits design tokens, standard keywords and shadow rings', () => {
  for (const declaration of [
    'z-index: var(--z-chrome)',
    'Z-INDEX: auto',
    'z-index: inherit',
    'border-radius: var(--radius)',
    'border-radius: 0',
    'border-radius: 50%',
    'border-top-left-radius: calc(var(--tile-radius) + 3px)',
    'border-radius: 0 var(--radius) calc(var(--tile-radius) + 3px) 50%',
    'box-shadow: var(--elevation-2)',
    'box-shadow: inset 3px 0 var(--accent), var(--elevation-3)',
    'box-shadow: 0 0 0 var(--frame-ring) var(--selection-marker)',
    'box-shadow: inset 3px 0 rgb(1, 2, 3), var(--elevation-3)',
    'box-shadow: inset 0 0 0 1px var(--accent), var(--bevel), var(--elevation-1)',
  ]) assert.deepEqual(lintCss(declaration), [], declaration);
});

test('CSS rejects hard-coded z-index values, radii and outer shadows', () => {
  for (const declaration of [
    'z-index: 40',
    'z-index: -1',
    'z-index: var(--index)',
    'border-radius: 7px',
    'border-radius: 999px',
    'border-top-right-radius: 8px',
    'border-radius: var(--radius) 3px',
    'border-radius: calc(3px + 3px)',
    'box-shadow: 0 12px 30px var(--shadow)',
    'box-shadow: inset 3px 0 var(--accent), 0 12px 34px var(--shadow)',
    'box-shadow: 0 6px 18px color-mix(in srgb, black 25%, transparent), var(--elevation-3)',
    'box-shadow: var(--bevels), var(--elevation-1)',
  ]) assert.deepEqual(lintCss(declaration).map(message => message.ruleId), ['repograph/css-tokens'], declaration);
});

test('CSS exempts the design token definitions', () => {
  assert.deepEqual(lintCss('z-index: 40; border-radius: 7px; box-shadow: 0 12px 30px black', 'src/design/tokens.css'), []);
  assert.deepEqual(lintCss('z-index: 40', 'src/other-design/tokens.css').map(message => message.ruleId), ['repograph/css-tokens']);
});

test('Lucide permits the designated sizes and stroke widths and ignores other components', () => {
  assert.deepEqual(lintJsx(`
    import { Search } from 'lucide-react';
    import { Badge } from './Badge';
    const view = <>
      <Search size={14} strokeWidth={1.5} />
      <Search size={16} strokeWidth={2} />
      <Search size={20} strokeWidth={2.5} />
      <Search size={24} />
      <Search size={32} />
      <Search size="24" strokeWidth={'2.5'} />
      <Search size={computedSize} />
      <Badge size={17} />
    </>;
  `), []);
});

test('Lucide rejects non-designated numeric literals, including on aliased imports', () => {
  for (const [tag, attribute] of [
    ['Search', 'size={13}'],
    ['SearchIcon', 'size={17}'],
    ['SearchIcon', 'size={29}'],
    ['Search', 'strokeWidth={1.3}'],
    ['SearchIcon', 'strokeWidth={3}'],
    ['SearchIcon', 'size="17"'],
    ['SearchIcon', "strokeWidth={'3'}"],
  ]) {
    const code = `const view = <${tag} ${attribute} />; import { Search, Search as SearchIcon } from 'lucide-react';`;
    assert.deepEqual(lintJsx(code, 'src/View.jsx').map(message => message.ruleId), ['repograph/icon-size'], `${tag} ${attribute}`);
  }
  const dynamic = `import { Lock } from 'lucide-react'; const ModeIcon = Lock; const view = <ModeIcon size={13} />;`;
  assert.deepEqual(lintJsx(dynamic, 'src/View.tsx').map(message => message.ruleId), ['repograph/icon-size']);
});

function lintActiveCss(source: string) {
  return linter.verify(source, [{
    files: ['**/*.css'],
    language: 'css/css',
    languageOptions: { tolerant: true },
    plugins: { css, repograph: { rules: { 'no-active-transform': noActiveTransformRule } } },
    rules: { 'repograph/no-active-transform': 'error' },
  }], { filename: 'src/view.css' });
}

test('CSS rejects transform and scale on :active selectors while permitting color feedback', () => {
  assert.deepEqual(lintActiveCss('.button:active { background: var(--wash); border-color: var(--ink); }'), []);
  assert.deepEqual(lintActiveCss('.button:active { transform: none; }'), []);
  assert.deepEqual(lintActiveCss('.button:hover { scale: 1.02; }'), []);
  for (const source of [
    '.button:active { scale: .97; }',
    '.button:active:not(:disabled) { transform: scale(.96); }',
    '.row:active { translate: 0 1px; }',
    '.row:active { rotate: 2deg; }',
  ]) assert.deepEqual(lintActiveCss(source).map(message => message.ruleId), ['repograph/no-active-transform'], source);
});
