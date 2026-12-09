import type { CommitDetail, Ref, TextFile, TreeNode } from '@contract';
import { texts } from '../../../mock/snapshot/documents';
import { nodes } from '../../../mock/snapshot/files';
import { refs } from '../../../mock/snapshot/refs';
import { scenario } from './scenario';

export const graphDemo = !scenario || ['phase3', 'phase3-installed', 'phase3-no-git', 'phase3-configless'].includes(scenario);
export const graphGit = scenario !== 'phase3-no-git';
export const demoDoc = 'docs/art/art-bible.md';
export const entryPoint = 'prototype/src/main.ts';
export const removedName = 'paintedMaterial';
export const movedRaw = 'docs/art/explore/';
export const movedDestination = 'docs/art/style-reference';

export const examplePlugin = { id: 'code-symbols', name: '程式碼引用', description: '找出專案內的程式引用。' };

export const driftHistory: Record<'latest' | 'removal' | 'move' | 'document', CommitDetail> = {
  latest: {
    sha: 'a2176cd000000000000000000000000000000001', short: 'a2176cd', author: '原型小組', date: '2026-12-02T09:00:00Z',
    subject: '整理原型的畫面與操作入口', parents: ['bc14e9f000000000000000000000000000000002'],
    body: '原型入口改為統一註冊操作與畫面，既有設計說明需要重新核對。',
    files_changed: 1, insertions: 35, deletions: 12, files: [{ path: entryPoint, old_path: null, status: 'modified', additions: 35, deletions: 12, binary: false, kind: 'code' }],
  },
  removal: {
    sha: 'bc14e9f000000000000000000000000000000002', short: 'bc14e9f', author: '原型小組', date: '2026-12-01T12:30:00Z',
    subject: '移除原型中舊的 paintedMaterial', parents: ['ce218a1000000000000000000000000000000003'],
    body: '將舊的材質入口併入畫面實作，不再保留 paintedMaterial。',
    files_changed: 1, insertions: 0, deletions: 1, files: [{ path: 'prototype/src/render/sceneApp.ts', old_path: null, status: 'modified', additions: 0, deletions: 1, binary: false, kind: 'code' }],
  },
  move: {
    sha: 'ce218a1000000000000000000000000000000003', short: 'ce218a1', author: '美術小組', date: '2026-11-30T11:00:00Z',
    subject: '將美術探索筆記移到風格參考資料夾', parents: ['de9134c000000000000000000000000000000004'],
    body: '原本的探索資料改在同一份風格參考索引維護。',
    files_changed: 1, insertions: 0, deletions: 0, files: [{ path: movedDestination + '/README.md', old_path: 'docs/art/explore/README.md', status: 'renamed', additions: 0, deletions: 0, binary: false, kind: 'doc' }],
  },
  document: {
    sha: 'de9134c000000000000000000000000000000004', short: 'de9134c', author: '美術小組', date: '2026-11-28T09:00:00Z',
    subject: '記錄美術規格與原型對照', parents: [], body: '',
    files_changed: 1, insertions: 262, deletions: 0, files: [{ path: demoDoc, old_path: null, status: 'added', additions: 262, deletions: 0, binary: false, kind: 'doc' }],
  },
};
export const mockAssistant = { plugin: 'graph-guide', revision: 'graph-guide-1', label: '示範助理' };

const examples: Record<string, readonly [string, string, string][]> = {
  'prototype/src/render/sceneApp.ts': [['mountHud', '../ui/hud', 'prototype/src/ui/hud.ts']],
  'prototype/src/ui/hud.ts': [['createWorld', '../sim/world', 'prototype/src/sim/world.ts']],
  'prototype/src/sim/world.ts': [['mountScene', '../render/sceneApp', 'prototype/src/render/sceneApp.ts']],
  'prototype/src/ui/sandboxPanel.ts': [['createSandbox', '../sim/sandbox', 'prototype/src/sim/sandbox.ts']],
  'prototype/src/sim/sandbox.ts': [['createWorld', './world', 'prototype/src/sim/world.ts']],
  'prototype/src/sim/autopilot.ts': [['createWorld', './world', 'prototype/src/sim/world.ts']],
};

const definitions: Record<string, string> = {
  'sceneApp.ts': "export const mountScene = () => mountHud();",
  'hud.ts': "export const mountHud = () => createWorld().status;",
  'world.ts': "export const createWorld = () => ({ status: 'ready', view: mountScene });",
  'sandbox.ts': 'export const createSandbox = () => ({ world: createWorld() });',
  'autopilot.ts': 'export const runAutopilot = () => ({ world: createWorld(), step: 1 });',
  'sandboxPanel.ts': 'export const mountSandboxPanel = () => createSandbox();',
  'moveMarker.ts': 'export const moveMarker = (x: number, y: number) => ({ x, y });',
  'types.ts': 'export type Position = { x: number; y: number };',
  'constants.ts': 'export const TILE_SIZE = 32;',
  'theme.css': ':root { color-scheme: dark; }',
};

const dirname = (path: string) => path.slice(0, path.lastIndexOf('/'));
export const graphNodes: Record<string, TreeNode> = {};
export const graphTexts: Record<string, TextFile> = {};
export const graphRefs: Ref[] = [];
export const graphCodeRefs: Ref[] = [];

if (graphDemo) {
  const { zone, role } = nodes[entryPoint];
  const encoder = new TextEncoder();
  for (const original of refs) {
    if (original.kind !== 'import' || !original.target || nodes[original.target] || graphNodes[original.target]) continue;
    const path = original.target;
    const name = path.split('/').at(-1)!;
    const imports = examples[path] ?? [];
    const statements = imports.map(([symbol, specifier]) => 'import { ' + symbol + " } from '" + specifier + "';");
    const content = [...statements, ...(statements.length ? [''] : []), definitions[name], ''].join('\n');
    const size = encoder.encode(content).length;
    graphTexts[path] = { path, size, content, truncated: false, language: name.endsWith('.css') ? 'css' : 'typescript' };
    graphNodes[path] = { path, name, size, zone, role, kind: 'code', type: 'file', files: null, noise: false, git: 'tracked', has_children: false };
    for (let dir = dirname(path); !nodes[dir]; dir = dirname(dir)) {
      const current = graphNodes[dir];
      graphNodes[dir] = { path: dir, name: dir.split('/').at(-1)!, size: (current?.size ?? 0) + size, files: (current?.files ?? 0) + 1,
        type: 'dir', kind: null, zone, role, noise: false, git: null, has_children: true };
    }
    imports.forEach(([, raw, target], index) => graphCodeRefs.push({ from: path, line: index + 1, col: statements[index].indexOf(raw) + 1,
      raw, target, kind: 'extractor:import', origin: { plugin_id: examplePlugin.id, revision: 'code-symbols-1' }, anchor: null, target_type: 'file', broken: false }));
  }
  const raw = '../../prototype/src/main.ts';
  const paragraph = '原型的畫面與操作入口見[原型程式](' + raw + ')。';
  const original = texts[demoDoc];
  const content = original.content + '\n\n' + paragraph + '\n';
  graphTexts[demoDoc] = { ...original, content, size: encoder.encode(content).length };
  graphRefs.push({ from: demoDoc, line: original.content.split('\n').length + 2, col: paragraph.indexOf(raw) + 1,
    kind: 'md_link', raw, target: entryPoint, anchor: null, target_type: 'file', broken: false });
}
