import type { CommitDetail, Ref } from '@contract';
import { commits, diffs } from '../../../mock/snapshot/git';
import { refs } from '../../../mock/snapshot/refs';
import { scenario } from './scenario';

export const graphDemo = !scenario || ['phase3', 'phase3-installed', 'phase3-no-git', 'phase3-configless'].includes(scenario);
export const graphGit = scenario !== 'phase3-no-git';
export const demoDoc = 'docs/visual-language.md';
export const entryPoint = 'viewer/src/main.ts';
export const removedName = 'legacyContourFill';
export const removedFrom = 'viewer/src/render/chartView.ts';
export const movedRaw = '/design/explore/';
export const movedDestination = 'design/palette';

export const examplePlugin = { id: 'code-symbols', name: 'Code references', description: 'Find TypeScript imports in the atlas viewer.' };

function commitFor(path: string, status: CommitDetail['files'][number]['status']) {
  const commit = commits.find(commit => commit.files.some(file => file.path === path && file.status === status));
  if (!commit) throw new Error(`Missing atlas history for ${path}`);
  return commit;
}

export const driftHistory = {
  latest: commitFor(entryPoint, 'modified'),
  removal: commitFor(removedFrom, 'modified'),
  move: commitFor(`${movedDestination}/README.md`, 'renamed'),
  document: commitFor(demoDoc, 'added'),
};
export const removedLine = diffs.find(diff => diff.rev === driftHistory.removal.sha && diff.path === removedFrom)
  ?.diff.split('\n').find(line => line.startsWith('-') && line.includes(removedName))?.slice(1) ?? '';
export const mockAssistant = { plugin: 'graph-guide', revision: 'graph-guide-1', label: 'Atlas guide' };

export const graphCodeRefs: Ref[] = graphDemo ? refs.flatMap(ref =>
  ref.kind === 'import' && ref.from !== entryPoint && !ref.broken ? [{ ...ref, kind: 'extractor:import',
    origin: { plugin_id: examplePlugin.id, revision: 'code-symbols-1' } }] : []) : [];
