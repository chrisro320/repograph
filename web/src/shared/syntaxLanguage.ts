import type { SyntaxLanguage } from './syntax';

const aliases = new Map(Object.entries({
  bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash',
  c: 'c', h: 'c', cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  csharp: 'csharp', 'c#': 'csharp', cs: 'csharp',
  css: 'css', scss: 'scss', diff: 'diff', patch: 'diff', docker: 'docker', dockerfile: 'docker',
  go: 'go', ini: 'ini', cfg: 'ini', java: 'java',
  javascript: 'javascript', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', gltf: 'json', kotlin: 'kotlin', kt: 'kotlin', kts: 'kotlin', lua: 'lua',
  make: 'makefile', makefile: 'makefile', mk: 'makefile', markdown: 'markdown', md: 'markdown',
  markup: 'markup', html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup',
  php: 'php', python: 'python', py: 'python', ruby: 'ruby', rb: 'ruby', rust: 'rust', rs: 'rust',
  sql: 'sql', swift: 'swift', toml: 'toml',
  typescript: 'typescript', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  yaml: 'yaml', yml: 'yaml',
} satisfies Record<string, SyntaxLanguage>));

export function syntaxLanguage(label: string, path?: string) {
  const language = aliases.get(label.trim().toLowerCase()) ?? null;
  if (!path) return language;
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const suffix = name.lastIndexOf('.');
  const extension = aliases.get(suffix > 0 ? name.slice(suffix + 1) : name === 'makefile' || name === 'dockerfile' ? name : '') ?? null;
  if ((language === 'javascript' && extension === 'jsx') || (language === 'typescript' && extension === 'tsx') ||
    (language === 'css' && extension === 'scss')) return extension;
  return language ?? extension;
}
