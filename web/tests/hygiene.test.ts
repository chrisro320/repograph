import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrokenRef, FormatMismatch, Hygiene, JobState, ModuleGraph, Orphan } from '@contract';
import { parseHash } from '../src/routes/index';
import { duplicateRepair, duplicateSelection, suggestedCopy } from '../src/features/hygiene/duplicateData';
import type { DuplicateCopy } from '../src/features/hygiene/duplicateData';
import type { DuplicateAccess } from '../src/features/hygiene/DuplicateEvidence';
import { DETAIL_SIZE, groupBroken, jobProgress, LIST_SIZE, managedEntries, paginate, partitionOrphans, radarCapacity, selectPage, triageTabs } from '../src/features/hygiene/model';
import type { SectionProps } from '../src/features/hygiene/RadarSection';
import { radarHref, readRoute } from '../src/features/hygiene/route';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { Broken, Formats, Naming } = await import('../src/features/hygiene/IssueSections');
const { Duplicates, Hotspots } = await import('../src/features/hygiene/StorageSections');
const { Orphans } = await import('../src/features/hygiene/Orphans');
css.deregister();

const real: Hygiene = JSON.parse(readFileSync(new URL('../mock/hygiene.json', import.meta.url), 'utf8'));
const route = (hash: string) => readRoute(parseHash(hash).params);
const broken = (from: string, line: number, raw: string, noise = false): BrokenRef => ({
  from, line, col: 1, raw, kind: 'md_link', target: raw, anchor: null, target_type: 'missing', broken: true, source_zone: null, source_noise: noise,
});
const orphan = (path: string, via_dir: number, ephemeral_refs: number, noise = false): Orphan => ({
  path, via_dir, ephemeral_refs, noise, size: 12, kind: 'image', zone: null, role: null,
});
const format = (path: string, noise: boolean): FormatMismatch => ({ path, noise, size: 2049, ext: 'png', detected: 'jpg', zone: 'art' });
const empty = (state: JobState): Hygiene => ({
  state, progress: { state, total: 100, done: state === 'ready' ? 100 : 42, error: state === 'error' ? '比對中止' : null },
  hotspots: [], duplicates: [], duplicate_wasted_bytes: 0, orphans: [], broken: [], naming: [], format_mismatches: [],
  naming_enabled: false,
  ref_scope: { analysed: [], skipped: [] },
});

function render(screen: ComponentType<SectionProps & { duplicateAccess: DuplicateAccess }>, report: Hygiene, hash: string) {
  return renderToStaticMarkup(createElement(screen, {
    report, route: route(hash), header: null, zones: new Map(),
    duplicateAccess: { writable: false, reviewFields: [], revision: null, scanVersion: 0 },
  }));
}

test('the real scan keeps the same byte totals, group membership and diagnostic headline eligibility', t => {
  assert.equal(real.hotspots.length, 29);
  assert.equal(real.duplicates.length, 2);
  assert.equal(real.duplicate_wasted_bytes, 31_748);
  let copies = 0, occupied = 0;
  for (const group of real.duplicates) {
    assert.ok(group.size > 0);
    assert.equal(group.wasted, group.size * (group.paths.length - 1));
    occupied += group.wasted; copies += group.paths.length;
  }
  assert.equal(occupied, real.duplicate_wasted_bytes);
  assert.equal(copies, 5);
  const quiet = partitionOrphans(real.orphans, false), all = partitionOrphans(real.orphans, true);
  assert.deepEqual([quiet.silent.length, quiet.indirect.length, quiet.noise], [132, 5, 5]);
  assert.deepEqual([all.silent.length, all.indirect.length], [134, 8]);
  const clean = groupBroken(real.broken, false), full = groupBroken(real.broken, true);
  assert.deepEqual([clean.total, clean.groups.length, clean.noise], [4, 3, 1]);
  assert.deepEqual([full.total, full.groups.length], [5, 4]);
  assert.equal(clean.groups.find(group => group.path === 'docs/visual-language.md')?.refs.length, 2);
  assert.equal(real.naming.length, 0);
  const formats = managedEntries(real.format_mismatches, false);
  assert.deepEqual([formats.items.length, formats.noise, real.format_mismatches.length], [1, 1, 2]);
  t.diagnostic(`${real.hotspots.length} hotspots; ${real.duplicates.length} groups / ${copies} files / ${occupied} B; ` +
    `orphans ${quiet.silent.length} + ${quiet.indirect.length} (${quiet.noise} hidden); broken ${clean.total} in ${clean.groups.length} sources (${clean.noise} hidden); ` +
    `format mismatches ${formats.items.length} (${formats.noise} hidden); naming ${real.naming.length}`);
});

test('folder-only and ephemeral-only mentions are both indirect, with counts within the current noise scope', () => {
  const data = [orphan('unused', 0, 0), orphan('task-only', 0, 2), orphan('dir-only', 4, 0), orphan('both', 3, 1), orphan('dist/unused', 0, 0, true)];
  const quiet = partitionOrphans(data, false);
  assert.deepEqual(quiet.silent, [data[0]]);
  assert.deepEqual(quiet.indirect, data.slice(1, 4));
  assert.equal(quiet.noise, 1);
  const all = partitionOrphans(data, true);
  assert.deepEqual(all.silent, [data[0], data[4]]);
  assert.deepEqual(all.indirect, quiet.indirect);
  assert.equal(all.noise, 1);
});

test('groups by source before paging; raw targets and same-line positions are not coalesced', () => {
  const data = [broken('docs/a.md', 7, '../duplicate#one'), broken('b.md', 1, 'missing.png'), broken('docs/a.md', 2, 'a?b'),
    { ...broken('docs/a.md', 7, '../duplicate#two'), col: 8 }, broken('.tasks/n.md', 9, 'noise', true)];
  const result = groupBroken(data, false);
  assert.equal(result.total, 4);
  assert.equal(result.noise, 1);
  assert.deepEqual(result.groups.map(s => s.path), ['docs/a.md', 'b.md']);
  assert.deepEqual(result.groups[0].refs, [data[2], data[0], data[3]]);
  assert.equal(groupBroken(data, true).groups.length, 3);
  const refs = Array.from({ length: DETAIL_SIZE + 3 }, (_, i) => broken('同一份 & note.md', i + 4, `../assets/target#${i}`));
  const html = render(Broken, { ...empty('running'), broken: refs }, radarHref(route('#/hygiene?section=broken&detailPage=2'), { detailPage: 2 }));
  assert.equal((html.match(/data-radar-row=/g) ?? []).length, 1);
  assert.match(html, /href="#\/tree\?path=%E5%90%8C%E4%B8%80%E4%BB%BD\+%26\+note.md&amp;line=10"/);
  assert.match(html, /打開第 10 行/);
  assert.match(html, /\.\.\/assets\/target#8/);
  assert.doesNotMatch(html, /\.\.\/assets\/target#0/);
});

test('format mismatches retain exact named/detected formats, zone, size, path and independent hidden count', () => {
  const data = [format('art/hero.png', false), format('dist/a.png', true)];
  assert.deepEqual(managedEntries(data, false), { items: [data[0]], noise: 1 });
  assert.deepEqual(managedEntries(data, true), { items: data, noise: 1 });
  const report = { ...empty('ready'), format_mismatches: data };
  const html = render(Formats, report, '#/hygiene?section=formats');
  for (const text of ['副檔名與內容不符', 'art/hero.png', '.png', 'jpg', 'art', '2,049 位元組']) assert.ok(html.includes(text), text);
  assert.match(html, /popover="auto" aria-label="顯示選項"/);
  assert.match(html, /data-radar-noise[^>]*><span>含過程檔與第三方<\/span><small>1 檔<\/small>/);
  assert.doesNotMatch(html, /dist\/a.png/);
  assert.match(render(Formats, report, '#/hygiene?section=formats&noise=1&selected=dist%2Fa.png'), /data-radar-inspect="dist\/a.png"/);
});

test('selection and both page levels round-trip; section/filter changes reset incompatible state', () => {
  const all = Array.from({ length: 2 * LIST_SIZE + 1 }, (_, i) => `製作/part & ${i}.png`);
  const base = route('#/hygiene?section=orphans&noise=1&orphan=indirect');
  const picked = radarHref(base, { selected: all.at(-1)! });
  const detail = radarHref(route(picked), { detailPage: 3 });
  const active = selectPage(all, name => name, route(detail));
  assert.deepEqual([active.page, active.items.length, active.selection], [3, 1, all.at(-1)]);
  const pageBack = radarHref(route(detail), { page: 2 });
  assert.deepEqual(route(pageBack), { ...base, page: 2 });
  assert.equal(selectPage(all, name => name, route(pageBack)).selection, all[LIST_SIZE]);
  assert.deepEqual(route(detail), { ...base, selected: all.at(-1), detailPage: 3 });
  assert.deepEqual(route(radarHref(route(detail), { orphan: 'silent' })), { ...base, orphan: 'silent' });
  assert.deepEqual(route(radarHref(route(detail), { noise: false })), { ...base, noise: false });
  assert.deepEqual(route(radarHref(route(detail), { section: 'duplicates' })), route('#/hygiene?section=duplicates'));
  assert.equal(selectPage(all, name => name, { ...base, selected: 'gone' }).selection, undefined);
  assert.equal(paginate(all, 999, LIST_SIZE).page, 3);
  assert.equal(route('#/hygiene?section=toString&page=-2&detailPage=NaN').section, 'broken');
  assert.equal(route('#/hygiene?page=-2&detailPage=NaN').detailPage, 1);
});

test('radar fills tall lists, keeping the file and filter stable as page capacity changes', () => {
  const items = Array.from({ length: 87 }, (_, i) => `art/${i}.jpg`);
  const base = route('#/hygiene?section=orphans&orphan=indirect');
  const rows = radarCapacity(1260, 80);
  assert.equal(rows, 15);
  assert.equal(radarCapacity(1260, 104), 12);
  assert.equal(radarCapacity(300, 80), LIST_SIZE);
  assert.equal(radarCapacity(0, 0), LIST_SIZE);
  const page = (requested: typeof base, limit: number) => selectPage(items, name => name, requested, limit);
  const third = route(radarHref({ ...base, rows }, { page: 3 }));
  assert.equal(page(third, rows).start, 30);
  assert.equal(page(third, rows).items.length, rows);
  assert.equal(page(third, 12).selection, items[30]);
  assert.equal(page(third, 12).page, 3);
  assert.equal(page(third, 20).page, 2);
  assert.equal(page(third, 20).selection, items[30]);
  assert.equal(page({ ...third, selected: items[43] }, 12).page, 4);
  assert.equal(page({ ...third, selected: items[43] }, 12).selection, items[43]);
  assert.equal(page({ ...base, page: 3 }, rows).selection, items[2 * LIST_SIZE]);
  assert.deepEqual(route(radarHref(third, { orphan: 'silent' })), { ...base, orphan: 'silent' });
  const all = Array.from({ length: page(base, rows).pages }, (_, i) => page({ ...base, rows, page: i + 1 }, rows).items);
  assert.deepEqual(all.flat(), items);
});

test('duplicates have bounded group and copy pages and exact byte counts', () => {
  const copies = Array.from({ length: 2 * DETAIL_SIZE + 1 }, (_, i) => `viewer/copy-${i}.png`);
  const head = { hash: 'a'.repeat(64), size: 2049, paths: copies, wasted: 2049 * (copies.length - 1) };
  const extra = Array.from({ length: LIST_SIZE }, (_, i) => ({ hash: (i + 256).toString(16).padStart(64, '0'),
    size: 32, paths: [`copy-${i}/a.png`, `copy-${i}/b.png`], wasted: 32, noise: false }));
  const report = { ...real, duplicates: [head, ...real.duplicates, ...extra],
    duplicate_wasted_bytes: real.duplicate_wasted_bytes + head.wasted + extra.length * 32 };
  const html = render(Duplicates, report, `#/hygiene?section=duplicates&selected=${head.hash}&detailPage=3`);
  assert.equal((html.match(/data-radar-row=/g) ?? []).length, LIST_SIZE);
  assert.match(html, /viewer\/copy-12.png/);
  assert.doesNotMatch(html, /viewer\/copy-11.png/);
  assert.match(html, /2,049 位元組/);
  assert.match(html, /24,588 位元組/);
  assert.match(html, /重複占用/);
  assert.match(html, /aria-label="最多可回收 /);
  assert.doesNotMatch(html, /同一份內容|>最多可回收|>每份大小/);
  assert.match(html, /copy-stack.*data-measure="copies" role="img" aria-label="13 份"/);
  assert.doesNotMatch(html, /radar-visual|volume-bar|<progress/);
  assert.match(html, /重複路徑分頁：上一頁/);
});

test('the only suggested copy is supported by stronger evidence than the rest', () => {
  const group = real.duplicates[0];
  const [art, build, original] = group.paths;
  const copy = (path: string, protect: NonNullable<DuplicateCopy['asset']>['protect']): DuplicateCopy => ({
    path, asset: { path, name: path, kind: 'image', mtime: '2026-12-01', zone: null, dup_group: group.hash, cleanup: null, protect },
  });
  const copies = new Map([[art, copy(art, ['approved'])], [build, copy(build, [])], [original, copy(original, ['used', 'protected_zone'])]]);
  assert.equal(suggestedCopy(copies), original);
  copies.set(art, copy(art, ['used']));
  assert.equal(suggestedCopy(copies), undefined);
  copies.set(art, { path: art });
  assert.equal(suggestedCopy(copies), undefined);
});

test('duplicate repair counts only verified copies across pages and never substitutes a stale keeper', () => {
  const paths = Array.from({ length: DETAIL_SIZE * 2 }, (_, i) => `folder/copy-${i}.txt`);
  const group = { hash: 'a'.repeat(64), size: 512, paths, wasted: (paths.length - 1) * 512, noise: false };
  const copies = new Map(paths.map((path): [string, DuplicateCopy] => [path, {
    path, refs: [], file: { path, name: path, type: 'file', size: 512, files: null, kind: 'doc', zone: null,
      role: 'experiment', noise: false, git: null, has_children: false },
  }]));
  assert.equal(duplicateRepair(group, copies).keep, undefined);
  const keep = paths.at(-1)!;
  copies.get(keep)!.file!.role = 'canonical';
  const suggested = duplicateRepair(group, copies);
  assert.equal(suggested.keep, keep);
  assert.equal(suggested.suggested, true);
  assert.equal(suggested.bytes, group.wasted);
  copies.get(paths[0])!.refs = [{ match: 'via_dir', source: 'official' }] as never;
  copies.get(paths[1])!.refs = [{ match: 'exact', source: 'ephemeral' }] as never;
  copies.get(paths[2])!.file!.noise = true;
  copies.get(paths[3])!.refs = undefined;
  copies.get(paths[4])!.file!.size = 256;
  copies.get(paths[5])!.planned = true;
  assert.equal(duplicateRepair(group, copies).keep, undefined);
  const chosen = duplicateRepair(group, copies, paths[6]);
  assert.deepEqual(chosen.paths, paths.slice(7, -1));
  assert.equal(chosen.skipped, 7);
  assert.equal(chosen.bytes, 512 * chosen.paths.length);
  assert.equal(duplicateRepair(group, copies, paths[2]).paths.length, 0);
  assert.equal(duplicateRepair(group, copies, 'old.txt').keep, undefined);
  assert.equal(duplicateRepair({ ...group, noise: true }, copies, keep).paths.length, 0);
});

test('selected duplicate media include protected and previously marked files', () => {
  const group = real.duplicates[0];
  const [first, second, third] = group.paths;
  const copy = (path: string, cleanup: NonNullable<DuplicateCopy['asset']>['cleanup'], protect: NonNullable<DuplicateCopy['asset']>['protect'] = []): DuplicateCopy => ({
    path, asset: { path, name: path, kind: 'image', mtime: '2026-12-01', zone: null, dup_group: group.hash, cleanup, protect },
  });
  const copies = new Map([[first, copy(first, 'to_clean')], [second, copy(second, null)], [third, copy(third, null, ['protected_zone'])]]);
  const result = duplicateSelection(group, copies, new Set([first, second, third]));
  assert.deepEqual(result.paths, [first, second, third]);
  assert.equal(result.bytes, group.size * 3);
  copies.set(third, { path: third });
  const incompleteGroup = duplicateSelection(group, copies, new Set([second]));
  assert.deepEqual(incompleteGroup.paths, [second]);
  assert.equal(incompleteGroup.bytes, group.size);
});

test('pending, running and failed jobs pass through usable sections and never call an unfinished empty result clean', () => {
  for (const state of ['pending', 'running', 'error'] as const) {
    const partial = { ...empty(state), hotspots: real.hotspots, broken: real.broken, duplicates: real.duplicates.slice(0, 1),
      naming: [{ path: 'Bad NAME.md', rule: '^[a-z]+$', zone: 'docs' }] };
    assert.match(render(Broken, partial, '#/hygiene?section=broken'), /docs\/visual-language.md/);
    assert.ok(render(Duplicates, partial, '#/hygiene?section=duplicates').includes(`${real.duplicates[0].wasted.toLocaleString('en-US')} 位元組`));
    assert.match(render(Naming, partial, '#/hygiene?section=naming'), /\^\[a-z\]\+\$/);
    const noGroups = render(Duplicates, empty(state), '#/hygiene?section=duplicates');
    assert.match(noGroups, /尚無檢查結果/);
    assert.doesNotMatch(noGroups, /沒有內容相同/);
    assert.match(noGroups, state === 'error' ? /健檢已中止/ : /健檢進行中/);
  }
  assert.match(render(Duplicates, empty('ready'), '#/hygiene?section=duplicates'), /沒有內容相同/);
  assert.match(render(Naming, real, '#/hygiene?section=naming'), /沒有違反分區命名規則/);
});

test('large orphan and naming lists stay bounded with full paths, measures and rule evidence on the selected page', () => {
  const orphans = Array.from({ length: 2 * LIST_SIZE + 1 }, (_, i) => orphan(`art/unused-${i}.png`, 0, 0));
  const naming = orphans.map(item => ({ path: item.path, zone: 'art', rule: '^IMG_[0-9]+$' }));
  const ref_scope = { ...real.ref_scope, skipped: [...real.ref_scope.skipped, { ext: 'json', files: 1, reason: 'too_large' as const }] };
  const report = { ...empty('ready'), ref_scope, orphans: [...orphans, orphan('dist/b.png', 1, 1, true)], naming };
  const html = render(Orphans, report, '#/hygiene?section=orphans&page=2');
  assert.equal((html.match(/data-radar-row=/g) ?? []).length, LIST_SIZE);
  assert.match(html, /data-radar-inspect="art\/unused-8.png"/);
  assert.match(html, /17 件/);
  assert.match(html, /已分析來源中未發現引用/);
  assert.match(html, /<details class="radar-coverage"><summary aria-label="已分析：.*未分析：/);
  assert.doesNotMatch(html, />已分析：|>未分析：|<progress/);
  for (const { ext, files } of ref_scope.analysed) assert.ok(html.includes(`<code>${ext}</code><b>${files}</b>`));
  assert.match(html, /toml<\/code><b>1<\/b><span>副檔名未設定.*json<\/code><b>1<\/b><span>超過 2 MiB/);
  assert.match(html, /僅資料夾或過程檔/);
  assert.match(html, /<span>含過程檔與第三方<\/span><small>1 件<\/small>/);
  assert.match(html, /href="#\/assets\?path=art%2Funused-8.png&amp;preview=1"/);
  assert.match(html, /href="#\/tree\?path=art%2Funused-8.png"/);
  const end = render(Naming, report, '#/hygiene?section=naming&selected=art%2Funused-16.png');
  assert.equal((end.match(/data-radar-row=/g) ?? []).length, 1);
  assert.match(end, /data-radar-inspect="art\/unused-16.png"/);
  assert.match(end, /\^IMG_\[0-9\]\+\$/);
});

test('inline signals keep distinct filtered totals and true coverage without summary sentences', () => {
  const report = { ...real, ref_scope: { analysed: [{ ext: 'ts', files: 699 }], skipped: [{ ext: 'json', files: 355, reason: 'too_large' as const }] } };
  const html = render(Broken, report, '#/hygiene?section=broken');
  assert.match(html, /data-measure="broken" role="img" aria-label="失效連結 4 處"/);
  assert.match(html, /data-measure="files" role="img" aria-label="來源檔案 3 個檔案"/);
  assert.match(html, /aria-label="已分析：699 檔 · 未分析：355 檔"/);
  assert.doesNotMatch(html, />已分析：|>未分析：|處斷鏈 ·/);
  assert.match(html, /signal-bar.*width:66\./);
  assert.doesNotMatch(render(Broken, empty('running'), '#/hygiene?section=broken'), /signal-bar|NaN/);
  for (const [files, skipped] of [[34, 25], [9999, 1], [10, 0], [0, 10]]) {
    const ref_scope = { analysed: [{ ext: 'md', files }], skipped: [{ ext: 'exe', files: skipped, reason: 'extension' as const }] };
    const coverage = render(Broken, { ...report, ref_scope }, '#/hygiene?section=broken');
    assert.ok(coverage.includes(`width:${100 * files / (files + skipped)}%`));
  }
  const withNoise = render(Broken, report, '#/hygiene?section=broken&noise=1');
  assert.match(withNoise, /aria-label="失效連結 5 處"/);
  assert.match(withNoise, /aria-label="來源檔案 4 個檔案"/);
});

test('only configured checks appear, findings outrank passed checks and space is separate', () => {
  const report = { ...empty('ready'), orphans: [orphan('unused', 0, 0)], broken: [broken('scratch/a.md', 2, 'gone', true)] };
  const graph = { rules: [{ enabled: false }], coverage: { pending: false, covered: 0, code_files: 0 }, violations: { total: 0 } } as ModuleGraph;
  const drift = { state: 'ready' as const, complete: true, git: false, dismissed: 0, docs: [] };
  const tabs = triageTabs(report, graph, drift, null, false);
  assert.deepEqual(tabs.map(tab => tab.section), ['orphans', 'broken', 'formats', 'duplicates', 'drift']);
  assert.equal(tabs[1].count, 0);
  graph.rules[0].enabled = true;
  graph.violations.total = 1;
  const configured = triageTabs({ ...report, naming_enabled: true }, graph, drift, [], true);
  assert.deepEqual(configured.slice(0, 2).map(tab => tab.section), ['orphans', 'boundaries']);
  assert.ok(configured.some(tab => tab.section === 'naming' && tab.count === 0));
  assert.ok(configured.some(tab => tab.section === 'plugins'));
  assert.equal(readRoute(new URLSearchParams(), tabs[0].section).section, 'orphans');
  assert.equal(readRoute(new URLSearchParams('section=formats'), tabs[0].section).section, 'formats');
});

test('space links reset incompatible selection, preserve noise, and expose an unambiguous route back', () => {
  const legacy = route('#/hygiene?section=hotspots&selected=art%2Fphotos&noise=1&page=4');
  assert.equal(legacy.dir, 'art');
  const entered = route(radarHref(legacy, { dir: 'art/photos' }));
  assert.deepEqual(entered, { ...legacy, dir: 'art/photos', selected: null, page: 1 });
  assert.equal(route(radarHref(entered, { section: 'duplicates' })).dir, '');
  const html = renderToStaticMarkup(createElement(Hotspots, { header: null, route: entered, zones: new Map(), retry() {},
    resource: { state: 'ready', data: { path: 'art/photos', noise_files: 1, children: [
      { path: 'art/photos/sky', directory: true, bytes: 300, files: 3, zone: 'art', role: null, noise: false, managed_media: true },
      { path: 'art/photos/readme.txt', directory: false, bytes: 50, files: 1, zone: 'art', role: null, noise: false, managed_media: false },
    ] } },
  }));
  assert.match(html, /data-measure="space".*350 B.*data-measure="files".*4 個檔案/);
  assert.match(html, /href="#\/hygiene\?section=hotspots&amp;noise=1&amp;dir=art">art/);
  assert.match(html, /href="#\/hygiene\?section=hotspots&amp;noise=1&amp;dir=art%2Fphotos%2Fsky"/);
  assert.match(html, /href="#\/assets\?q=art%2Fphotos%2Fsky%2F"/);
  assert.match(html, /href="#\/tree\?path=art%2Fphotos%2Fsky&amp;noise=1"/);
  assert.match(html, /data-file-path="art\/photos\/readme.txt"/);
  assert.doesNotMatch(html, /radar-visual|volume-bar|<progress/);
});

test('progress follows live counters while checking, preserving terminal job and transport distinctions', () => {
  const { progress: pending } = empty('pending'), { progress: running } = empty('running'), { progress: error } = empty('error');
  const later = { ...running, done: 75 };
  assert.equal(jobProgress(pending, later), later);
  assert.equal(jobProgress(running, later), later);
  assert.equal(jobProgress(later, running), later);
  assert.equal(jobProgress(error, pending), error);
  assert.equal(jobProgress(running, error), error);
  assert.equal(jobProgress(undefined, error), error);
});
