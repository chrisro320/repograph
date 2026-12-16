import type { AssetItem, ChangeEntry, CommitBrief, CoverPreview, FileDiff, GitSummary, Hygiene, Overview, SizeEntry, StatusCounts } from '@contract';
import { docs as documentSeeds, texts } from '../../mock/snapshot/documents';
import { commits as history, diffs, worktreeDiff } from '../../mock/snapshot/git';
import { commitNotes, commitOf, mockLog } from './mock/gitHistory';
import { base } from '../../mock/snapshot/project';
import { assetItem, duplicateIndex, inboundIndex } from './mock/assetFacts';
import { contentChanged, visibleMeta } from './mock/content';
import { cleanupMethods } from './mock/cleanup';
import { scan, spaceLevel } from './mock/hygieneData';
import { catalogMethods, docEntries, entries, planItem, plans } from './mock/catalog';
import { assets, capturedUrl, fileEdits, fileExtracts, fileUrl, isUnder, localUrl, mediaUrl, missing, nodes, originalNodes, pathRefs, rasterCover, refPosition, textEdits, textFile, treeChildren } from './mock/files';
import { delay, hygieneState, meta, progress, registerScanCatalog, requireWritable, rescan, scanAfterMove, toggleMockReadOnly, waitForScan } from './mock/jobs';
import { revision } from './mock/revision';
import { libraryMethods } from './mock/library';
import { manageMethods } from './mock/manage';
import { graphMethods, repairHygiene, repairHygieneBatch } from './mock/graph';
import { graphAssistantMethods } from './mock/graphAssistant';
import { mockAssistant } from './mock/graphFixtures';
import { advanceJudge, judgeMethods } from './mock/judging';
import { modelReads, modelWrites } from './mock/models';
import { pluginMethods } from './mock/plugins';
import { comparePath } from './mock/order';
import { scenario } from './mock/scenario';
import { scanCatalog } from './mock/scanCatalog';
import { setFacts, setOf, setRef } from './mock/setFacts';
import { setMethods } from './mock/sets';
import { structureFile } from './mock/structure';
import { RequestError } from './client';
import type { Client } from './client';
import type { judgeTools as HttpTools, projects as HttpProjects } from './fetch';

const prefixes = base.zones.flatMap(zone => zone.paths.map(path => ({ path, id: zone.id }))).sort((a, b) => b.path.length - a.path.length);
const zoneOf = (path: string) => prefixes.find(prefix => isUnder(path, prefix.path))?.id ?? null;
function assetItems(): AssetItem[] {
  const ready = hygieneState() === 'ready';
  const result: AssetItem[] = [];
  for (const [path, asset] of assets) if (nodes.has(path)) result.push(assetItem(asset, entries.get(path), ready));
  return result;
}
const head = history[0];
function workingChanges(): ChangeEntry[] {
  const changes: ChangeEntry[] = [];
  for (const [path, source] of fileEdits) {
    const node = originalNodes.get(path)!;
    if (node.git === 'tracked') changes.push({ path, old_path: null, status: source === null ? 'deleted' : 'modified', staged: false, kind: node.kind! });
  }
  return changes.sort((a, b) => comparePath(a.path, b.path));
}
const brief = ({ sha, short, date, author, subject }: CommitBrief): CommitBrief => ({ sha, short, date, author, subject });
const gitSummary = (): GitSummary => ({
  branch: scenario === 'git-worktree' ? 'fixture/git-worktree' : 'main', upstream: scenario === 'git-worktree' ? null : 'origin/main',
  ahead: scenario === 'git-worktree' ? 0 : history.length, behind: 0, head: brief(head), changed: workingChanges().length, untracked: 0,
});

function workingDiff(path: string): FileDiff | undefined {
  if (!fileEdits.has(path) || originalNodes.get(path)?.git !== 'tracked') return;
  const node = originalNodes.get(path)!;
  const after = nodes.has(path) ? { rev: 'WORKTREE', path } : null;
  const binary = assets.has(path);
  const beforeLines = texts[path]?.content.trimEnd().split('\n') ?? [];
  const afterLines = !binary && after ? textFile(path).content.trimEnd().split('\n') : [];
  const diff = binary ? '' : [`--- a/${path}`, after ? `+++ b/${path}` : '+++ /dev/null',
    `@@ -1,${beforeLines.length} +${after ? 1 : 0},${afterLines.length} @@`, ...beforeLines.map(l => `-${l}`), ...afterLines.map(l => `+${l}`)].join('\n');
  return { path, rev: 'WORKTREE', kind: node.kind!, binary, before: { rev: 'HEAD', path }, after, diff, truncated: false };
}

function hygiene(): Hygiene {
  const job = progress();
  const state = job.state;
  const duplicates = state === 'ready' ? duplicateIndex().groups : [];
  const live = ({ path }: { path: string }) => fileEdits.get(path) !== null;
  const broken: Hygiene['broken'] = scan.broken.flatMap(row => {
    const edited = textEdits.get(row.from)?.refs.get(refPosition(row));
    return edited && !edited.broken ? [] : [{ ...row, ...edited }];
  });
  for (const [path, source] of fileEdits) {
    if (source !== null) continue;
    for (const { match, ...ref } of inboundIndex.get(path) ?? []) {
      if (match === 'exact') broken.push({ ...ref, target_type: 'missing', broken: true, source_zone: zoneOf(ref.from), source_noise: true });
    }
  }
  return { ...scan, state, progress: job, duplicates, duplicate_wasted_bytes: duplicates.reduce((sum, g) => sum + g.wasted, 0),
    broken, orphans: fileEdits.size ? scan.orphans.filter(live).map(o => fileEdits.has(o.path) ? { ...o, size: nodes.get(o.path)!.size } : o) : scan.orphans,
    naming: fileEdits.size ? scan.naming.filter(live) : scan.naming,
    format_mismatches: scan.format_mismatches.filter(item => nodes.has(item.path)),
    hotspots: fileEdits.size ? scan.hotspots.map(h => {
      const dir = nodes.get(h.path);
      return dir ? { ...h, bytes: dir.size, files: dir.files! } : h;
    }).sort((a, b) => b.bytes - a.bytes || comparePath(a.path, b.path)) : scan.hotspots,
  };
}

function overview(): Overview {
  const health = hygiene();
  const totals = { ...base.totals, kinds: { ...base.totals.kinds } };
  const zones = base.zones.map(zone => ({ ...zone, kinds: { ...zone.kinds } }));
  for (const [path] of fileEdits) {
    const original = originalNodes.get(path)!, current = nodes.get(path);
    const zone = zones.find(zone => zone.id === (original.zone ?? '_unzoned'))!;
    for (const summary of [totals, zone]) {
      summary.bytes += (current?.size ?? 0) - original.size;
      if (!current) { summary.files--; summary.kinds[original.kind!]--; }
    }
  }
  const by_status: StatusCounts = { planned: 0, unreviewed: totals.kinds.image + totals.kinds.video + totals.kinds.audio + totals.kinds.model,
    draft: 0, in_review: 0, approved: 0, rejected: 0, archived: 0 };
  const reviewByZone = new Map<string | null, number>();
  const count = (id: string | null) => reviewByZone.set(id, 1 + (reviewByZone.get(id) ?? 0));
  for (const [path, entry] of entries) {
    if (!nodes.has(path)) continue;
    by_status.unreviewed--;
    const status = contentChanged(path, entry) ? 'in_review' : entry.status;
    by_status[status]++;
    if (status === 'in_review') count(nodes.get(path)?.zone ?? null);
  }
  for (const plan of plans) {
    by_status[plan.status]++;
    count(zoneOf(plan.target_path));
  }
  const covers = new Map<string, CoverPreview>();
  for (const asset of assets.values()) {
    const id = asset.zone ?? '_unzoned';
    if (covers.has(id)) continue;
    const cover = rasterCover(asset.path);
    if (cover) covers.set(id, cover);
  }
  const ephDirs = new Map<string, { path: string; bytes: number; files: number; zone: string | null; depth: number; childBytes: number }>();
  for (const dir of [...nodes.values()].filter(n => n.type === 'dir' && n.role === 'ephemeral' && n.files && n.size && n.path)
    .sort((a, b) => comparePath(a.path, b.path))) {
    const parentPath = dir.path.includes('/') ? dir.path.slice(0, dir.path.lastIndexOf('/')) : '';
    const ancestor = ephDirs.get(parentPath);
    const depth = ancestor ? (ancestor.childBytes += dir.size, ancestor.depth + 1) : 0;
    ephDirs.set(dir.path, { path: dir.path, bytes: dir.size, files: dir.files!, zone: dir.zone, depth, childBytes: 0 });
  }
  const canExpand = (d: { bytes: number; childBytes: number }) => d.childBytes * 2 >= d.bytes;
  const ephemeral_hotspots: SizeEntry[] = [...ephDirs.values()].filter(d => {
    if (d.depth > 2 || (d.depth < 2 && canExpand(d))) return false;
    let cur = d.path;
    for (let step = 0; step < d.depth; step++) {
      cur = cur.slice(0, cur.lastIndexOf('/'));
      const anc = ephDirs.get(cur);
      if (!anc || !canExpand(anc)) return false;
    }
    return true;
  }).sort((a, b) => b.bytes - a.bytes || comparePath(a.path, b.path)).slice(0, 6)
    .map(d => ({ path: d.path, bytes: d.bytes, files: d.files, zone: d.zone, role: 'ephemeral', noise: true }));
  const recentSince = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentByZone = new Map<string, number>();
  for (const asset of assets.values()) {
    if (Date.parse(asset.mtime) < recentSince) continue;
    const zone = asset.zone ?? '_unzoned';
    recentByZone.set(zone, (recentByZone.get(zone) ?? 0) + 1);
  }
  const docTitles = new Map(documentSeeds.map(doc => [doc.path, doc.title]));
  return {
    project: { ...base.project, key_docs: base.project.key_docs.map(doc => {
      const meta = docEntries.get(doc.path);
      const target = meta?.replaced_by;
      return { ...doc, title: (nodes.has(doc.path) && docTitles.get(doc.path)) || doc.path.split('/').at(-1) || doc.path,
        exists: nodes.has(doc.path), maturity: meta?.maturity ?? null,
        has_newer_version: !!target, newer_version_missing: !!target && (!nodes.has(target) || !docTitles.has(target)) };
    }) }, totals, ephemeral_hotspots,
    ignored_dirs: [],
    zones: zones.map(zone => ({ ...zone, cover: covers.get(zone.id) ?? null, review_todo: reviewByZone.get(zone.id === '_unzoned' ? null : zone.id) ?? 0,
      recent_files: recentByZone.get(zone.id) ?? 0 })),
    catalog: { planned: plans.length, planned_fulfilled: plans.filter(plan => planItem(plan).fulfilled).length, by_status },
    health: { hygiene_state: health.state, broken_refs: health.broken.filter(ref => !ref.source_noise).length,
      duplicate_groups: health.state === 'ready' ? health.duplicates.filter(group => !group.noise).length : null,
      duplicate_wasted_bytes: health.state === 'ready' ? health.duplicates.reduce((sum, group) => sum + (group.noise ? 0 : group.wasted), 0) : null,
      orphan_assets: health.orphans.filter(file => !file.noise).length, naming_violations: health.naming.length,
      format_mismatches: health.format_mismatches.filter(file => !file.noise).length,
      bloat: health.hotspots.filter(dir => !dir.noise).slice(0, 3) },
    git: gitSummary(),
  };
}

registerScanCatalog(scanCatalog);
export const mockControls = { toggleReadOnly: toggleMockReadOnly };
export const api: Client = {
  meta: async signal => { signal?.throwIfAborted(); advanceJudge(); return meta(signal); },
  rescan,
  setKeyDocs: async ({ paths }) => {
    requireWritable();
    const known = new Map(base.project.key_docs.map(doc => [doc.path, doc]));
    const next: string[] = [];
    for (const path of paths.map(value => value.trim())) {
      if (!path || next.includes(path)) continue;
      if (!nodes.has(path) && !known.has(path)) throw new RequestError(400, 'bad_request', `找不到檔案：${path}`);
      next.push(path);
    }
    if (next.length > 24) throw new RequestError(400, 'bad_request', '最多可釘選 24 份文件。');
    base.project.key_docs = next.map(path => known.get(path) ?? { path, title: path.split('/').at(-1) ?? path, exists: nodes.has(path),
      maturity: null, has_newer_version: false, newer_version_missing: false });
    scanAfterMove();
    return { revision: revision(), item: { paths: next } };
  },
  setLinkedMedia: async ({ path }) => missing(path),
  includeInScan: async ({ path }) => {
    requireWritable();
    throw new RequestError(400, 'bad_request', `「${path}」目前沒有被略過，請重新整理後再試。`);
  },
  overview: async signal => { await waitForScan(signal); return overview(); },
  tree: async (path, includeNoise = false, signal) => {
    await waitForScan(signal);
    return { path, children: treeChildren(path, includeNoise) };
  },
  text: async (path, signal) => { await waitForScan(signal); return textFile(path); },
  structure: async (path, signal) => { await waitForScan(signal); return structureFile(path); },
  refs: async (path, signal) => { await waitForScan(signal); return pathRefs(path); },
  extracts: async (path, signal) => { await waitForScan(signal); return fileExtracts(path); },
  panels: async (_path, _mount, signal) => { await waitForScan(signal); return { panels: [] }; },
  preview: async (path, _page, signal) => { await waitForScan(signal); return missing(path); },
  planAction: async ({ plugin }) => missing(plugin),
  planImport: async ({ plugin }) => missing(plugin),
  applyPlan: async id => missing(id),
  discardPlan: async id => ({ plan_id: id }),
  ...graphAssistantMethods,
  assets: async (query = {}, signal) => {
    await waitForScan(signal);
    const needle = query.q?.trim().toLowerCase();
    const inventory = assetItems();
    const matches = (asset: AssetItem) => {
      return (!query.kind?.length || query.kind.includes(asset.kind) || query.kind.includes('psd') && ['psd', 'psb'].includes(asset.ext))
        && (!query.zone?.length || query.zone.includes(asset.zone ?? '_unzoned'))
        && (!query.status?.length || (asset.status !== 'planned' && query.status.includes(asset.status)))
        && (!query.category?.length || query.category.some(id => id === '_none' ? asset.category === null :
          query.descendants === false ? asset.category === id : asset.category !== null && isUnder(asset.category, id)))
        && (!query.tag?.length || query.tag.every(tag => asset.tags.includes(tag)))
        && (!query.suggested && !query.suggestion || (() => {
          const matches = (category: string | null) => !query.suggestion || (query.suggestion === '_none'
            ? category === null : category !== null && isUnder(category, query.suggestion));
          const set = query.sets ? setOf(asset.path) : undefined;
          return set ? set.state === 'proposed' && matches(set.category)
            : asset.suggestion !== null && matches(asset.suggestion.category);
        })())
        && (!query.ref?.length || query.ref.some(ref => ref === 'duplicate' ? asset.dup_group !== null : ref === 'referenced' ? asset.inbound > 0 : asset.inbound === 0))
        && (!query.cleanup?.length || asset.cleanup !== null && (query.cleanup.includes('any') || query.cleanup.includes(asset.cleanup)))
        && (query.include_noise !== false && !query.suggestion || !nodes.get(asset.path)?.noise)
        && (!needle || [asset.path, asset.category, query.sets ? asset.set?.title : null, ...asset.tags, entries.get(asset.path)?.review_note]
          .some(value => value?.toLowerCase().includes(needle)));
    };
    let items = inventory.filter(asset => matches(asset));
    if (query.orphan_class) {
      const paths = new Set(scan.orphans.filter(o =>
        (o.via_dir || o.ephemeral_refs ? 'indirect' : 'silent') === query.orphan_class).map(o => o.path));
      items = items.filter(asset => paths.has(asset.path));
    }
    if (query.sets === 'collapse') {
      const filtered = !!(query.kind?.length || query.zone?.length || query.status?.length || query.category?.length ||
        query.suggested || query.suggestion || query.tag?.length || query.ref?.length || query.cleanup?.length ||
        needle || query.include_noise === false || query.orphan_class);
      const members = new Map<string, Set<string>>();
      if (filtered) for (const asset of items) {
        if (asset.set) {
          const paths = members.get(asset.set.id) ?? new Set<string>();
          paths.add(asset.path);
          members.set(asset.set.id, paths);
        }
      }
      const byPath = new Map(inventory.map(item => [item.path, item]));
      const seen = new Set<string>();
      const candidates = items;
      items = [];
      for (const asset of candidates) {
        const set = setOf(asset.path);
        if (!set) items.push(asset);
        else if (!seen.has(set.id)) {
          seen.add(set.id);
          const matching = members.get(set.id);
          const cover = byPath.get(setFacts(set, matching).cover) ?? asset;
          items.push(matching ? { ...cover, set: setRef(set, cover.path, matching) } : cover);
        }
      }
    }
    const sort = query.sort ?? 'path';
    const key = sort.replace(/^-/, '') as 'path' | 'size' | 'mtime' | 'inbound';
    const dir = sort.startsWith('-') ? -1 : 1;
    items.sort((a, b) => (query.sets ? Number(!!b.set) - Number(!!a.set) : 0) ||
      dir * (key === 'size' || key === 'inbound' ? a[key] - b[key] : comparePath(a[key], b[key])) || comparePath(a.path, b.path));
    const offset = query.offset ?? 0;
    const position = query.set_at !== undefined ? items.findIndex(item => item.set?.id === query.set_at) :
      query.path_at !== undefined ? items.findIndex(item => item.path === query.path_at) : -1;
    const nextSet = query.set_at !== undefined && position >= 0 && query.sets && items[position + 1]?.set ? position + 1 : -1;
    return {
      total: items.length, offset, items: items.slice(offset, offset + Math.min(500, query.limit ?? 120)),
      ...(query.layout ? {
        layout: items.map(({ width, height }) => width && height ? Math.max(1, Math.round(height / width * 1000)) : 0),
        layout_width: items.map(({ width, height }) => width && height ? width : 0),
      } : {}),
      ...(position >= 0 ? { position } : {}), ...(nextSet >= 0 ? { next_set: nextSet } : {}),
    };
  },
  asset: async (path, signal) => {
    await waitForScan(signal);
    const item = assetItem(assets.get(path) ?? missing(path), entries.get(path), hygieneState() === 'ready');
    const commit = history.find(commit => commit.files.some(file => file.path === path));
    const entry = entries.get(path);
    return { ...item, meta: entry ? visibleMeta(path, entry) : null, refs: inboundIndex.get(path) ?? [],
      duplicates: item.dup_group ? duplicateIndex().byPath.get(path)!.paths.filter(p => p !== path) : [], git_last: commit ? brief(commit) : null };
  },
  ...setMethods,
  ...catalogMethods,
  ...cleanupMethods,
  ...libraryMethods,
  ...manageMethods,
  ...graphMethods,
  repairHygiene,
  repairHygieneBatch,
  ...judgeMethods,
  hygiene: async signal => { await waitForScan(signal); return hygiene(); },
  hygieneSpace: async (path, includeNoise, signal) => {
    await waitForScan(signal);
    if (nodes.get(path)?.type !== 'dir') return missing(path);
    return spaceLevel(nodes, path, includeNoise);
  },
  pluginChecks: async signal => { await waitForScan(signal); return { checks: [] }; },
  gitSummary: async signal => { await waitForScan(signal); return gitSummary(); },
  gitStatus: async signal => { await waitForScan(signal); return { changes: workingChanges() }; },
  gitLog: async (query, signal) => { await waitForScan(signal); return mockLog(query); },
  gitCommit: async (sha, signal) => {
    await waitForScan(signal);
    return commitOf(sha);
  },
  gitNote: async (sha, signal) => {
    await waitForScan(signal);
    return commitNotes.get(commitOf(sha).sha) ?? null;
  },
  explainCommit: async (sha, { plugin }, emit, signal) => {
    const commit = commitOf(sha);
    if (plugin !== mockAssistant.plugin) missing(plugin);
    const verbs = { added: '新增', deleted: '移除', renamed: '搬移', copied: '複製', modified: '更新', typechange: '改變類型' };
    const text = commit.files.slice(0, 4).map(file => `- ${verbs[file.status]} \`${file.path}\`，讓「${commit.subject}」這項調整落地。`).join('\n');
    emit({ event: 'status', data: { text: '正在等待模型回應。' } });
    try {
      await delay(400, signal);
      for (let at = 0; at < text.length; at += 6) {
        await delay(40, signal);
        emit({ event: 'text_delta', data: { text: text.slice(at, at + 6) } });
      }
    } catch (failure) {
      if (!signal?.aborted) throw failure;
      emit({ event: 'turn_done', data: { cancelled: true, incomplete: false } });
      return;
    }
    commitNotes.set(commit.sha, { sha: commit.sha, text, assistant: mockAssistant.label, at: Math.floor(Date.now() / 1000) });
    emit({ event: 'turn_done', data: { cancelled: false, incomplete: false } });
  },
  gitDiff: async (path, rev = 'WORKTREE', signal) => {
    await waitForScan(signal);
    if (scenario === 'git-worktree' && rev === 'WORKTREE' && path === worktreeDiff.path) return worktreeDiff;
    if (rev === 'WORKTREE') return workingDiff(path) ?? missing(`${rev}:${path}`);
    return diffs.find(diff => diff.path === path && diff.rev.startsWith(rev)) ?? missing(`${rev}:${path}`);
  },
  ...pluginMethods,
  ...modelReads,
  fileUrl,
  fileBlob: async (path, signal) => (await fetch(fileUrl(path), { signal })).blob(),
  thumbUrl: (path, _w, mtime) => `${mediaUrl(path, '.webp')}?v=${encodeURIComponent(mtime)}`,
  previewFrameUrl: (path, page, frame) => `/api/preview/frame?path=${encodeURIComponent(path)}&page=${page}&v=${encodeURIComponent(frame)}`,
  blobUrl: (rev, path) => {
    if (rev === 'WORKTREE') return fileUrl(path);
    if ((rev === 'HEAD' || rev === head.sha) && scenario !== 'git-worktree' && fileEdits.has(path)) return capturedUrl(path);
    const kind = originalNodes.get(path)?.kind ?? diffs.find(diff => diff.path === path || diff.before?.path === path)?.kind;
    return localUrl(`blob/${rev === 'HEAD' ? head.sha : rev}/${path}${kind === 'image' ? '.webp' : ''}`);
  },
};

export const judgeTools: typeof HttpTools = modelWrites;

const singleProject = () => Promise.reject(new RequestError(409, 'unavailable', '示範資料只有一個專案，無法切換。'));
export const projects: typeof HttpProjects = {
  list: async () => ({ current_id: null, recent: [] }),
  open: singleProject, openFolder: singleProject, setReadOnly: singleProject,
  remove: singleProject, restore: singleProject, browse: singleProject,
};
