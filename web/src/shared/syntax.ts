import type { Root } from 'hast';
import { refractor } from 'refractor/core';
import { syntaxColors } from './syntaxColors';
import type { HighlightedCode } from './syntaxMarkup';

const grammars = {
  bash: () => import('refractor/bash'),
  c: () => import('refractor/c'),
  cpp: () => import('refractor/cpp'),
  csharp: () => import('refractor/csharp'),
  css: () => import('refractor/css'),
  diff: () => import('refractor/diff'),
  docker: () => import('refractor/docker'),
  go: () => import('refractor/go'),
  ini: () => import('refractor/ini'),
  java: () => import('refractor/java'),
  javascript: () => import('refractor/javascript'),
  json: () => import('refractor/json'),
  jsx: () => import('refractor/jsx'),
  kotlin: () => import('refractor/kotlin'),
  lua: () => import('refractor/lua'),
  makefile: () => import('refractor/makefile'),
  markdown: () => import('refractor/markdown'),
  markup: () => import('refractor/markup'),
  php: () => import('refractor/php'),
  python: () => import('refractor/python'),
  ruby: () => import('refractor/ruby'),
  rust: () => import('refractor/rust'),
  scss: () => import('refractor/scss'),
  sql: () => import('refractor/sql'),
  swift: () => import('refractor/swift'),
  toml: () => import('refractor/toml'),
  typescript: () => import('refractor/typescript'),
  tsx: () => import('refractor/tsx'),
  yaml: () => import('refractor/yaml'),
};

export type SyntaxLanguage = keyof typeof grammars;
export type SyntaxRequest = { language: SyntaxLanguage } & ({ id: number; content: string } | { id?: never; content?: never });
export type SyntaxResult = { id: number; highlighted: HighlightedCode | null };

export async function loadSyntax(language: SyntaxLanguage) {
  if (!refractor.registered(language)) refractor.register((await grammars[language]()).default);
}

export async function highlightCode(content: string, language: SyntaxLanguage) {
  await loadSyntax(language);
  return refractor.highlight(content, language);
}

const styles = {
  keyword: 'keyword atrule rule',
  string: 'string char attr-value template-string',
  number: 'number boolean constant symbol',
  comment: 'comment prolog cdata',
  function: 'function function-variable title',
  type: 'class-name builtin namespace',
  attribute: 'attr-name property parameter selector',
  meta: 'tag doctype directive important macro coord',
  deletion: 'deleted',
  addition: 'inserted',
} satisfies Record<(typeof syntaxColors)[number], string>;

const classIds = new Map(syntaxColors.flatMap((color, index) => styles[color].split(' ').map(name => [name, index] as const)));

export function syntaxRuns(root: Root) {
  const packed: number[] = [];
  let offset = 0;
  function walk(nodes: Root['children'], parent: number) {
    for (const node of nodes) {
      if (node.type === 'text') {
        const start = offset;
        offset += node.value.length;
        if (parent < 0 || start === offset) continue;
        const length = packed.length;
        if (length && packed[length - 2] === start && packed[length - 1] === parent) packed[length - 2] = offset;
        else packed.push(start, offset, parent);
      } else if (node.type === 'element') {
        let style = -1;
        const classes = node.properties.className;
        if (Array.isArray(classes)) {
          for (const name of classes) {
            const candidate = typeof name === 'string' ? classIds.get(name) : undefined;
            if (candidate !== undefined && candidate > style) style = candidate;
          }
        }
        walk(node.children, style < 0 ? parent : style);
      }
    }
  }
  walk(root.children, -1);
  return Uint32Array.from(packed);
}
