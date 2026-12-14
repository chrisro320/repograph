import type { BoundaryRule, BoundaryRuleInput, ChangeBatch, DocDrift, DriftCommit, DriftFinding, DriftReport, HygieneRepairInput, Ref } from '@contract';
import { docMeta } from '../../../mock/catalog';
import { docs } from '../../../mock/snapshot/documents';
import { RequestError } from '../client';
import type { Client } from '../client';
import { authorize, docEntries } from './catalog';
import { currentRefs, isUnder, missing, nodes, pathRefs, refPosition, renameMedia, textEdits, textFile } from './files';
import { inboundIndex } from './assetFacts';
import { scan } from './hygieneData';
import type { TextEdit } from './files';
import { demoDoc, driftHistory, entryPoint, examplePlugin, graphDemo, graphGit, movedDestination, movedRaw, removedFrom, removedLine, removedName } from './graphFixtures';
import { dependencyRows, graphRead, impactRead, managed } from './graphTopology';
import type { Group } from './graphTopology';
import { meta, requireWritable, scanAfterMove, waitForScan } from './jobs';
import { comparePath } from './order';
import { codeExtractInstalled, codeExtractState } from './plugins';
import { changed, revision } from './revision';
import { registerUndoSource, runUndoable } from './undo';

const packRule: BoundaryRule = { id: 'viewer-entry', label: 'The entry point should call the chart facade', from: [entryPoint], to: ['viewer/src/sim'], source: 'pack:frontend-design-system', enabled: true };
const groups = new Map<string, Group>();
const overrides = new Map<string, BoundaryRule>();
const rules = () => [...(graphDemo && !overrides.has(packRule.id) ? [packRule] : []), ...overrides.values()];
let sequence = 0;
const makeId = (prefix: string) => prefix + '-' + (++sequence).toString(16).padStart(8, '0');

registerUndoSource({
  capture: () => ({ groups: new Map(groups), overrides: new Map(overrides) }),
  restore: snapshot => {
    const saved = snapshot as { groups: typeof groups; overrides: typeof overrides };
    groups.clear();
    overrides.clear();
    for (const [id, group] of saved.groups) groups.set(id, group);
    for (const [id, rule] of saved.overrides) overrides.set(id, rule);
  },
});

async function requireModuleConfig(match?: string) {
  await authorize(match);
  if (!meta().taxonomy_editable) throw new RequestError(409, 'conflict', '請先建立專案設定檔。');
}

function checkedPaths(paths: string[]) {
  const list = [...new Set(paths)];
  if (!list.length || list.some(path => !path || !nodes.has(path === '.' ? '' : path))) throw new RequestError(400, 'bad_request', '請選擇專案內已索引的路徑。');
  return list;
}

function saveRule(input: BoundaryRuleInput) {
  const from = checkedPaths(input.from), to = checkedPaths(input.to);
  const id = input.id ?? makeId('r');
  const entry: BoundaryRule = { id, label: input.label?.trim() || from.join('、') + ' → ' + to.join('、'), from, to,
    enabled: input.enabled ?? true, source: 'project' };
  return runUndoable(() => {
    overrides.set(id, entry);
    return { revision: changed(), item: entry };
  });
}

const encoder = new TextEncoder();
async function hash(content: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
const brokenKinds = new Set(['md_link', 'md_image', 'html_attr', 'mention']);
const driftCommit = ({ sha, short, date, subject }: DriftCommit): DriftCommit => ({ sha, short, date, subject });
const knownDoc = new Map(docs.map(doc => [doc.path, doc.title]));

function replacementFor(path: string, oldRaw: string, destination: string) {
  const suffix = oldRaw.match(/[?#].*$/)?.[0] ?? '';
  const directoryMark = oldRaw.slice(0, oldRaw.length - suffix.length).endsWith('/') ? '/' : '';
  if (oldRaw.startsWith('/')) return '/' + destination + directoryMark + suffix;
  const parent = path.split('/').slice(0, -1), next = destination.split('/');
  let shared = 0;
  while (parent[shared] !== undefined && parent[shared] === next[shared]) shared++;
  const prefix = shared < parent.length ? '../'.repeat(parent.length - shared) : oldRaw.startsWith('./') ? './' : '';
  return prefix + next.slice(shared).join('/') + directoryMark + suffix;
}

async function documentDrift(path: string, evidence: readonly Ref[]): Promise<DocDrift | null> {
  const title = knownDoc.get(path);
  if (!title || !managed(nodes.get(path))) return null;
  const findings: DriftFinding[] = [];
  for (const row of evidence) {
    if (!row.broken || !row.target || !brokenKinds.has(row.kind)) continue;
    if (graphDemo && graphGit && path === demoDoc && row.raw === movedRaw && nodes.has(movedDestination)) {
      findings.push({ kind: 'renamed', line: row.line, col: row.col, raw: row.raw, old_path: row.target, new_path: movedDestination,
        replacement: replacementFor(path, row.raw, movedDestination), commit: driftCommit(driftHistory.move) });
    } else findings.push({ kind: 'gone', line: row.line, col: row.col, raw: row.raw, old_path: row.target, commit: null });
  }
  const demoHistory = graphDemo && graphGit && path === demoDoc && !textEdits.has(path);
  if (!findings.length && !demoHistory) return null;
  const { content } = textFile(path);
  if (demoHistory) {
    const nameLine = content.split('\n').findIndex(line => line.includes('`' + removedName + '`')) + 1;
    if (nameLine) findings.push({ kind: 'removed_name', line: nameLine, name: removedName,
      evidence: { commit: driftCommit(driftHistory.removal), path: removedFrom, text: removedLine } });
    const pointer = evidence.find(row => !row.broken && row.target === entryPoint);
    if (pointer) findings.push({ kind: 'changed_after', line: pointer.line, target: entryPoint, commits: 1,
      lines: driftHistory.latest.insertions + driftHistory.latest.deletions, last: driftCommit(driftHistory.latest) });
  }
  findings.sort((a, b) => a.line - b.line);
  const sha256 = await hash(content);
  return { path, title, findings, sha256, since: demoHistory ? driftCommit(driftHistory.document) : null, basis: (await hash(JSON.stringify([sha256, findings]))).slice(0, 16) };
}

let driftVersion = -1, driftReadyAt = 0;
async function drift(path?: string): Promise<DriftReport> {
  const version = meta().scan.version;
  if (version !== driftVersion) { driftVersion = version; driftReadyAt = Date.now() + 1500; }
  if (Date.now() < driftReadyAt) return { state: 'running', git: graphGit, complete: false, docs: [], dismissed: 0 };
  const byDoc = new Map<string, Ref[]>();
  for (const row of currentRefs()) {
    if (path && row.from !== path || !knownDoc.has(row.from)) continue;
    const rows = byDoc.get(row.from);
    if (rows) rows.push(row); else byDoc.set(row.from, [row]);
  }
  const report: DriftReport = { state: 'ready', git: graphGit, complete: true, docs: [], dismissed: 0 };
  for (const [file, evidence] of byDoc) {
    const result = await documentDrift(file, evidence);
    if (!result) continue;
    if (docEntries.get(file)?.drift_ack === result.basis) report.dismissed++;
    else report.docs.push(result);
  }
  report.docs.sort((a, b) => b.findings.length - a.findings.length || comparePath(a.path, b.path));
  return report;
}

type Step = { path: string } & ({ next: string } | { before: TextEdit | undefined; after: TextEdit });
const rewrites = new Map<string, { batch: ChangeBatch; steps: Step[] }>();

function record(label: string, steps: Step[]) {
  const batch = { id: makeId('tx'), label, files: steps.length, created: Math.floor(Date.now() / 1000) };
  rewrites.set(batch.id, { batch, steps });
  scanAfterMove();
  return { batch_id: batch.id, label: batch.label, files: batch.files };
}

function moveMedia(path: string, next: string) {
  if (pathRefs(path).inbound.some(ref => ref.match === 'exact')) throw new RequestError(409, 'conflict', path);
  renameMedia(path, next);
  inboundIndex.delete(path);
  inboundIndex.set(next, pathRefs(next).inbound);
}

function repairStep(input: HygieneRepairInput): Step {
  const { path } = input;
  if (input.kind === 'format') {
    if (!scan.format_mismatches.some(row => row.path === path && !row.noise && row.detected === input.detected) || !nodes.has(path)) throw new RequestError(409, 'conflict', path);
    const next = path.slice(0, path.lastIndexOf('.') + 1) + input.detected;
    moveMedia(path, next);
    return { path, next };
  }
  const { raw, line, col } = input;
  const target = input.kind === 'broken' ? input.new_path : null;
  const file = target === null ? null : nodes.get(target) ?? missing(target);
  const text = textFile(path);
  const lines = text.content.split('\n');
  const before = textEdits.get(path);
  const refs = new Map(before?.refs);
  const positions = scan.broken.filter(ref => !ref.source_noise && ref.from === path && ref.line === line);
  const original = positions.find(ref => {
    const latest = refs.get(refPosition(ref)) ?? ref;
    return latest.broken && (latest.col === col || ref.col === col) && latest.raw === raw;
  });
  if (!original) throw new RequestError(409, 'conflict', path);
  const at = (refs.get(refPosition(original)) ?? original).col;
  const source = lines[line - 1];
  if (source?.slice(at - 1, at - 1 + raw.length) !== raw) throw new RequestError(409, 'conflict', path);
  const opening = file ? at - 1 : source.lastIndexOf('[', at - 1);
  const label = source.slice(opening + 1, source.lastIndexOf('](', at - 1));
  const closing = file ? at - 1 + raw.length : source.indexOf(')', at - 1 + raw.length) + 1;
  if (!file && (original.kind !== 'md_link' || opening < 0 || closing <= 0)) throw new RequestError(400, 'bad_request', path);
  const replacement = file && target ? replacementFor(path, file.type === 'dir' ? raw : raw.replace(/\/$/, ''), target) : label;
  lines[line - 1] = source.slice(0, opening) + replacement + source.slice(closing);
  const delta = replacement.length - (closing - opening);
  for (const row of positions) {
    const key = refPosition(row);
    const latest = refs.get(key) ?? row;
    if (row === original) refs.set(key, file && target ? { ...latest, raw: replacement, target, target_type: file.type, broken: false } : { ...latest, target: null, target_type: 'external', broken: false });
    else if (latest.col > at) refs.set(key, { ...latest, col: latest.col + delta });
  }
  const content = lines.join('\n');
  const after = { text: { ...text, content, size: encoder.encode(content).length }, refs };
  textEdits.set(path, after);
  return { path, before, after };
}

const repairLabel = (kind: HygieneRepairInput['kind']) => ({ format: '更正副檔名', broken: '重新連結', unlink: '移除連結' })[kind];

export const repairHygiene: Client['repairHygiene'] = async input => {
  requireWritable();
  return record(repairLabel(input.kind), [repairStep(input)]);
};

export const repairHygieneBatch: Client['repairHygieneBatch'] = async ({ items }) => {
  requireWritable();
  if (!items.length || items.some(item => item.kind !== items[0].kind)) throw new RequestError(400, 'bad_request', '一次只能修正同一類問題');
  const steps: Step[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let failure: unknown;
  for (const item of items) {
    try { steps.push(repairStep(item)); } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      failure ??= error;
      skipped.push({ path: item.path, reason: error.message });
    }
  }
  if (!steps.length) throw failure;
  return { ...record(repairLabel(items[0].kind), steps), repaired: steps.length, skipped };
};

export const graphMethods: Pick<Client, 'modules' | 'impact' | 'drift' | 'saveModuleGroup' | 'deleteModuleGroup' | 'saveBoundaryRule' | 'deleteBoundaryRule' | 'dismissDrift' | 'rewriteDrift' | 'undoChange' | 'lastChange'> = {
  modules: async ({ scope, docs = false } = {}, signal) => {
    await waitForScan(signal);
    const effective = rules();
    const { code, ...graph } = graphRead(groups, effective, dependencyRows(), scope, docs);
    const extractor = codeExtractState();
    const handles = graphDemo ? [...code].filter(path => /\.(?:ts|css)$/.test(path)).length : 0;
    return { ...graph, docs, rules: effective, scope: scope ?? null, coverage: { code_files: code.size,
      covered: extractor === 'off' ? 0 : handles, pending: extractor === 'running' && handles > 0,
      suggest: extractor === 'off' && handles > 0 ? { plugin_id: examplePlugin.id, name: examplePlugin.name, files: handles, installed: codeExtractInstalled() } : null } };
  },
  impact: async (path, includeNoise = false, signal) => {
    await waitForScan(signal);
    return impactRead(path, includeNoise, groups);
  },
  drift: async (path, signal) => {
    await waitForScan(signal);
    if (path && (!knownDoc.has(path) || !nodes.has(path))) return missing(path);
    return drift(path);
  },
  saveModuleGroup: async ({ id, label, paths }, match) => {
    await waitForScan();
    await requireModuleConfig(match);
    const members = checkedPaths(paths);
    const name = label.trim();
    if (!name) throw new RequestError(400, 'bad_request', '請填寫模組名稱。');
    const key = id ?? makeId('g');
    return runUndoable(() => {
      for (const [other, group] of groups) {
        if (other === key) continue;
        const paths = group.paths.filter(path => !members.includes(path));
        if (paths.length) groups.set(other, { ...group, paths }); else groups.delete(other);
      }
      groups.set(key, { id: key, label: name, paths: members });
      return { revision: changed(), item: { id: key } };
    });
  },
  deleteModuleGroup: async (id, match) => {
    await requireModuleConfig(match);
    if (!groups.has(id)) return missing(id);
    return runUndoable(() => { groups.delete(id); return { revision: changed() }; });
  },
  saveBoundaryRule: async (input, match) => {
    await requireModuleConfig(match);
    return saveRule(input);
  },
  deleteBoundaryRule: async (id, match) => {
    await requireModuleConfig(match);
    if (!overrides.has(id) && (!graphDemo || id !== packRule.id)) return missing(id);
    return runUndoable(() => {
      if (id === packRule.id) overrides.set(id, { ...packRule, enabled: false });
      else overrides.delete(id);
      return { revision: changed() };
    });
  },
  dismissDrift: async ({ path, basis, dismissed }, match) => {
    await authorize(match);
    const report = await documentDrift(path, currentRefs().filter(row => row.from === path));
    if (report?.basis !== basis) throw new RequestError(409, 'conflict', '提醒已變更，請重新查看。');
    const old = docEntries.get(path);
    const ack = dismissed ? basis : undefined;
    if (old?.drift_ack === ack) return { revision: revision(), item: { path, dismissed } };
    return runUndoable(() => {
      const entry = { ...(old ?? docMeta()), updated_at: new Date().toISOString() };
      if (ack) entry.drift_ack = ack; else delete entry.drift_ack;
      docEntries.set(path, entry);
      return { revision: changed(), item: { path, dismissed } };
    });
  },
  rewriteDrift: async ({ path, sha256, old_path, new_path }) => {
    requireWritable();
    const text = textFile(path);
    if (!knownDoc.has(path) || !nodes.has(new_path)) throw new RequestError(400, 'bad_request', '找不到文件或新路徑。');
    if (await hash(text.content) !== sha256 || textFile(path) !== text) throw new RequestError(409, 'conflict', '文件已變更，請重新查看。');
    const lines = text.content.split('\n');
    const before = textEdits.get(path);
    const refs = new Map(before?.refs);
    let count = 0;
    const offsets = new Map<number, number>();
    for (const row of currentRefs().filter(row => row.from === path).sort((a, b) => a.line - b.line || a.col - b.col)) {
      const shift = offsets.get(row.line) ?? 0;
      const previous = [...refs].find(([, ref]) => ref === row)?.[0] ?? refPosition(row);
      if (row.target && row.broken && brokenKinds.has(row.kind) && isUnder(row.target, old_path)) {
        const target = new_path + row.target.slice(old_path.length);
        const next = nodes.get(target);
        const line = lines[row.line - 1];
        const start = row.col - 1 + shift;
        const column = line?.slice(start, start + row.raw.length) === row.raw ? start : line?.indexOf(row.raw) ?? -1;
        if (!next || column < 0) continue;
        const raw = replacementFor(path, row.raw, target);
        lines[row.line - 1] = line.slice(0, column) + raw + line.slice(column + row.raw.length);
        offsets.set(row.line, shift + raw.length - row.raw.length);
        refs.set(previous, { ...row, raw, col: column + 1, target, target_type: next.type, broken: false });
        count++;
      } else if (shift) refs.set(previous, { ...row, col: row.col + shift });
    }
    if (!count) throw new RequestError(409, 'conflict', '文件已沒有可更新的路徑。');
    const content = lines.join('\n');
    const after = { text: { ...text, content, size: encoder.encode(content).length }, refs };
    const batch = { id: makeId('tx'), label: '更新文件中的路徑', files: 1, created: Math.floor(Date.now() / 1000) };
    rewrites.set(batch.id, { batch, steps: [{ before, after, path }] });
    textEdits.set(path, after);
    scanAfterMove();
    return { batch_id: batch.id, label: batch.label, files: batch.files };
  },
  undoChange: async id => {
    requireWritable();
    const { steps } = rewrites.get(id) ?? missing(id);
    if (steps.some(step => 'after' in step && textEdits.get(step.path) !== step.after && !steps.some(later => 'before' in later && later.before === step.after)))
      throw new RequestError(409, 'conflict', '文件已再次修改，無法復原這一批。');
    for (const step of steps.toReversed()) {
      if ('next' in step) moveMedia(step.next, step.path);
      else if (step.before) textEdits.set(step.path, step.before); else textEdits.delete(step.path);
    }
    rewrites.delete(id);
    scanAfterMove();
    return { batch_id: id };
  },
  lastChange: async (path, signal) => {
    await waitForScan(signal);
    return [...rewrites.values()].findLast(edit => edit.steps.some(step => step.path === path))?.batch ?? null;
  },
};
