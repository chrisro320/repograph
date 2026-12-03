import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ESLint } from 'eslint';
import { layerConfig } from '../lint/config.js';

// A miniature project isolates glob expansion and alias resolution from today's screen registry.
const temp = await mkdtemp(path.resolve(import.meta.dirname, '../lint/.layers-'));
const root = path.join(temp, 'web');
let eslint;
before(async () => {
  const files = {
    'contract/api.ts': 'export type Meta = { revision: string };',
    'web/src/features/a/card.css': '.a { display: grid }', 'web/src/features/b/card.css': '.b { display: grid }',
    'web/src/features/a/card.ts': 'export const card = "a";', 'web/src/features/b/card.ts': 'export const card = "b";',
    'web/src/api/hooks.ts': 'export const useRead = () => 1;',
    'web/vite.config.mjs': `import { fileURLToPath } from 'node:url';
      const here = p => fileURLToPath(new URL(p, import.meta.url));
      export default { resolve: { alias: [
        { find: '@v', replacement: here('./src') }, { find: /^screen\\/(.*)$/, replacement: here('./src/features/') + '$1' },
        { find: 'api', replacement: here('./src/api') }, { find: '@split', replacement: here('./src/features/a/card.ts') },
        { find: '@implementation', replacement: here('./src/api/mock.ts') }, { find: '@contract', replacement: here('../contract/api.ts') }
      ] } };`,
    'web/tsconfig.json': JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', baseUrl: '.', paths: {
      '@t/*': ['./src/*'], '@implementation': ['./src/api/fetch.ts'], '@contract': ['../contract/api.ts'],
      '@split': ['./src/features/b/card.ts'],
    } } }),
  };
  await Promise.all(Object.entries(files).map(async ([name, text]) => {
    const file = path.join(temp, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }));
  eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: await layerConfig(root) });
});
after(() => rm(temp, { recursive: true, force: true }));

const feature = 'features/a/View.tsx', css = 'features/a/view.css';
const boundary = 'repograph/boundary', network = 'repograph/endpoint';
async function lint(from, code) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, 'src', from) });
  assert.equal(result.fatalErrorCount, 0, `${code}: ${JSON.stringify(result.messages)}`);
  return result.messages;
}
async function allow(from, ...samples) {
  for (const code of samples) assert.deepEqual(await lint(from, code), [], `${from}: ${code}`);
}
async function deny(from, rule, pattern, ...samples) {
  for (const code of samples) {
    const messages = await lint(from, code);
    assert.ok(messages.some(m => m.ruleId === rule && pattern.test(m.message)), `${from}: ${code}\n${JSON.stringify(messages)}`);
  }
}

test('app composes screens; features and shared can use routes, design and public API', async () => {
  await allow('app/registry.tsx', `import('./local'); import('../features/b/card')`);
  await allow(feature, `import './card.css'; import type { View } from '../../routes'; export * from '../../shared/links'`,
    `import 'api/hooks'; import.meta.glob(['../../api/hooks.ts'])`,
    `import { api } from '../../api'; import { useRead } from '../../api/hooks'; import '../../api/index.ts'`);
  await allow('shared/ui.ts', `import '../design/ui'; import '../api'; import '../routes'`);
  await allow('routes/hash.ts', `export * from './names'`);
  await allow('api/mock.ts', `import '@implementation'; import '../../mock/snapshot/files'`);
});

test('app cannot be imported from below; routes, design and api do not acquire back edges', async () => {
  for (const from of [feature, 'shared/ui.ts', 'api/client.ts', 'design/ui.tsx', 'routes/hash.ts']) {
    await deny(from, boundary, /→ app\//, `import type { State } from '/src/app/state'`);
  }
  for (const next of ['api/hooks', 'design/ui', 'features/a/card', 'shared/url']) {
    await deny('routes/hash.ts', boundary, /Forbidden routes/, `export * from '../${next}'`);
  }
  await deny('design/ui.tsx', boundary, /Forbidden design/, `import '../routes'`, `import '../api'`, `import '../shared/ui'`);
  await deny('api/client.ts', boundary, /Forbidden api/, `import '../routes'`, `import '../design/ui'`);
  await deny('shared/ui.ts', boundary, /→ features\/a/, `import '../features/a/card'`);
  await deny('app/registry.tsx', boundary, /Forbidden app/, `import '../undeclared/private'`);
});

test('only the public API is accessible outside api, even indirectly or by alias', async () => {
  for (const from of [feature, 'app/registry.tsx', 'shared/ui.ts']) {
    await deny(from, boundary, /public api\/index or api\/hooks/, `import '@implementation'`, `import '@v/api/fetch?raw'`,
      `type X = typeof import('/src/api/client')`, `export * from '/src/api/hooks/internals'`, `export * from '/src/api/index/deep'`);
  }
  await deny(feature, boundary, /Forbidden/, `import '/mock/snapshot/files'`);
});

test('erased contract declarations and TS import types are available in every layer', async () => {
  for (const from of [feature, 'api/client.ts', 'app/registry.tsx', 'design/ui.ts', 'routes/hash.ts', 'shared/ui.ts']) {
    await allow(from, `import type { Meta } from '@contract'`, `export type { Meta } from '@contract'`,
      `export type * from '@contract'`, `type M = import('@contract').Meta`);
  }
  await allow(feature, `import type C = require('@contract')`);
});

test('contract cannot be loaded at runtime, even from api or with a different spelling', async () => {
  await deny('api/client.ts', boundary, /type-only/, `import '@contract'`, `import {} from '@contract'`,
    `import { type Meta } from '@contract'`, `export { type Meta } from '@contract'`,
    `import { type Meta, method } from '@contract'`, `export * from '@contract'`, `export { Meta } from '@contract'`,
    `import.meta.glob('@contract')`,
    'import(`@contract`)', `require('@contract')`, `import contract = require('@contract')`, `import '../../../contract/api'`);
});

test('static, type-query, re-export, literal dynamic and CommonJS edges resolve to the same feature', async () => {
  await allow(feature, `import type { card } from '@t/features/a/card'`, 'import(`screen/a/card`)', `export * from './card'`);
  await deny(feature, boundary, /features\/a → features\/b\/card/, `import '../b/card'`, `export * from '/src/features/b/card'`,
    `export type { card } from '@t/features/b/card'`, `import type { card } from '@v/features/b/card'`,
    `type T = typeof import('screen/b/card')`, `type U = import('src/features/b/card').card`,
    'import(`../b/card`)', `require('@v/features/b/card')`, `import C = require('../b/card')`);
  await allow(feature, `import('@split')`);
  await deny(feature, boundary, /features\/a → features\/b\/card/, `type X = typeof import('@split')`);
  await deny('app/registry.ts', boundary, /literal destination/, `import(screenModule)`);
});

test('external packages (including scoped packages, deep assets and CSS) remain legal; unknown aliases fail closed', async () => {
  await allow('design/ui.tsx', `import 'react'; import 'react-dom/client'; import type { ESLint } from 'eslint'; import '@tanstack/query-core'`,
    `import 'three/addons/libs/basis/basis_transcoder.wasm?url'`);
  await allow('design/fonts.css', `@import '@fontsource/inter/latin-400.css';`);
  await deny(feature, boundary, /Unresolved import/, `import '@unknown/b'`, `import 'new-alias/b'`);
});

test('Vite globs expand braces, wildcards, alias and root paths before checking each member', async () => {
  await allow(feature, `import.meta.glob('./*.{ts,css}', { eager: true })`, `import.meta.glob('@t/features/a/*.css')`,
    `import.meta.glob(['/src/features/{a,b}/*.ts', '!@v/features/b/**'])`,
    `import.meta.glob(['../*/*.css', '!../b/*.css'])`, `import.meta.glob('./card.*', { base: '/src/features/a' })`);
  await allow(feature, `import.meta.glob(['./*.ts', '!../../../node_modules/**', '!../../../../contract/**'])`,
    `import.meta.glob('@fontsource/inter/latin-400.css')`);
  await deny(feature, boundary, /features\/a → features\/b\/card/, `import.meta.glob('@v/features/{a,b}/*.ts')`,
    `import.meta.glob('../?/*.css')`, `import.meta.glob(['../**/*.ts', '!../b/*.css'])`,
    "import.meta.glob(`screen/b/*.ts`)", `import.meta.glob('./*.ts', { base: '../b' })`);
  await deny(feature, boundary, /literal/, 'import.meta.glob(`../${feature}/*.ts`)', `import.meta.glob(['./*.ts', ...extra])`);
});

test('CSS @import (quoted, url(), media and layer) obeys relative, Vite and TS boundaries', async () => {
  await allow(css, `@import './card.css';`, `@import url('card.css') layer(cards) screen;`, `@import '@t/features/a/card.css';`,
    `@import url(https://example.org/themes/base.css);`, `.empty {} .a { color: red !important }`);
  await deny(css, boundary, /features\/a → features\/b\/card.css/, `@import '../b/card.css';`,
    `@import url('@v/features/b/card.css') layer(views);`, `@import '@t/features/b/card.css' screen;`,
    `@IMPORT url(/src/features/b/card.css);`);
  await deny('design/colors.css', boundary, /Forbidden design → app/, `@import '@v/app/shell.css';`);
  await deny(css, boundary, /Unresolved import/, `@import '@new-alias/private.css';`);
});

test('only api issues network calls or builds backend URLs (literal, template, host and CSS)', async () => {
  await allow('api/fetch.ts', 'fetch(`/api/${method}`); window.fetch("/api/meta")');
  await allow(feature, `const fetch = () => 1; fetch()`, `const external = 'https://example.org/docs/api/v1'`);
  await deny(feature, 'no-restricted-globals', /fetch|XMLHttpRequest/, `fetch(path)`, `const send = fetch`, `new XMLHttpRequest()`);
  await deny(feature, 'no-restricted-properties', /fetch/, `window.fetch(path)`, 'globalThis[`fetch`](path)', `const { fetch: get } = self`);
  await deny(feature, network, /endpoint URLs/, `const url = '/api/assets?limit=10'`, 'const url = `/api/${resource}`',
    'const url = `${origin}/api/asset?path=${name}`', 'const url = `http://${host}/api/${name}`', `const url = './api/meta'`,
    `import('https://localhost/api/meta')`, `import 'https://localhost/api/tree'`,
    `const link = <a href="//localhost/api/meta"/>`);
  await deny(css, network, /endpoint URLs/, `.cover { background: url('/api/thumb?x'); }`,
    `@import 'https://127.0.0.1/api/file';`, `.cover { --thumb: url(/api/thumb); }`, `.cover { background: image-set('/api/file' 1x); }`);
});

test('representative forbidden edges produce real ESLint diagnostics', async t => {
  for (const [from, code] of [[feature, `import '@v/features/b/card'`], [feature, `type B = typeof import('@t/features/b/card')`],
    [feature, `import.meta.glob('../**/*.ts')`], [css, `@import url('@v/features/b/card.css');`]]) {
    const [message] = await lint(from, code);
    assert.equal(message?.ruleId, boundary);
    assert.match(message.message, /features\/a → features\/b\/card/);
    t.diagnostic(`${code} → ${message.ruleId}: ${message.message}`);
  }
});
