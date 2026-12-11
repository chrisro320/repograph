import type { Meta, Overview as OverviewData, PanelPlugin, Taxonomy, UnitType } from '@contract';
import { href } from '../../routes';
import { number } from '../../shared/format';

export type OverviewModuleSource = 'core' | 'plugin' | 'pack';
export type PluginSurfaceRole = 'headless' | 'widget' | 'workbench';
export type OverviewModuleId =
  | 'core.jumps'
  | 'core.space'
  | 'core.catalog'
  | 'core.keyDocs'
  | 'core.inbox'
  | 'core.pulse'
  | 'plugin.judging'
  | 'pack.units'
  | 'plugin.assistant'
  | 'plugin.panels'
  | 'plugin.extensions';

export type OverviewCardId = 'judging' | 'inbox' | 'units' | 'pulse' | 'assistant' | 'keyDocs' | 'panels';

export const defaultCardOrder: readonly OverviewCardId[] = ['judging', 'inbox', 'units', 'pulse', 'assistant', 'keyDocs', 'panels'];

export function overviewPanels(meta: Meta): PanelPlugin[] {
  return meta.panels.filter(panel => panel.mounts.includes('overview'));
}

export interface ExtensionSurfaceInfo {
  id: string;
  label: string;
  source: 'plugin' | 'pack';
  role: PluginSurfaceRole;
  showsOnOverview: boolean;
}

export function classifyExtensions(meta: Meta, unitTypes: readonly UnitType[]): ExtensionSurfaceInfo[] {
  const items: ExtensionSurfaceInfo[] = [];
  if (meta.judging.plugin) {
    items.push({
      id: `judge:${meta.judging.plugin}`,
      label: meta.judging.label ?? meta.judging.plugin,
      source: 'plugin',
      role: 'workbench',
      showsOnOverview: !meta.read_only && meta.judging.classify,
    });
  }
  for (const assistant of meta.assistants) {
    items.push({
      id: `assistant:${assistant.plugin}`,
      label: assistant.label,
      source: 'plugin',
      role: 'workbench',
      showsOnOverview: true,
    });
  }
  for (const panel of meta.panels) {
    const onOverview = panel.mounts.includes('overview');
    items.push({
      id: `panel:${panel.id}`,
      label: panel.title,
      source: 'plugin',
      role: onOverview ? 'widget' : 'headless',
      showsOnOverview: onOverview,
    });
  }
  for (const type of unitTypes) {
    items.push({
      id: `units:${type.id}`,
      label: type.label,
      source: 'pack',
      role: 'workbench',
      showsOnOverview: true,
    });
  }
  for (const pack of meta.packs) {
    items.push({
      id: `pack:${pack.name}`,
      label: pack.label,
      source: 'pack',
      role: 'headless',
      showsOnOverview: false,
    });
  }
  for (const plugin of meta.checks.plugins) {
    items.push({ id: `check:${plugin}`, label: plugin, source: 'plugin', role: 'headless', showsOnOverview: false });
  }
  for (const plugin of meta.extracts.plugins) {
    items.push({ id: `extract:${plugin}`, label: plugin, source: 'plugin', role: 'headless', showsOnOverview: false });
  }
  return items;
}

export interface OverviewModuleEntry {
  id: OverviewModuleId;
  source: OverviewModuleSource;
  role: PluginSurfaceRole | 'core';
  label: string;
  active: boolean;
}

export interface ResolvedOverviewModules {
  entries: OverviewModuleEntry[];
  activeIds: Set<OverviewModuleId>;
  extensions: ExtensionSurfaceInfo[];
}

export function resolveOverviewModules(input: {
  meta: Meta;
  unitTypes: readonly UnitType[];
  data: OverviewData;
  judgingReady: boolean;
}): ResolvedOverviewModules {
  const { meta, unitTypes, data, judgingReady } = input;
  const hasJudging = !meta.read_only && meta.judging.classify && judgingReady;
  const hasUnits = unitTypes.length > 0;
  const hasAssistant = meta.assistants.length > 0;
  const hasOverviewPanels = overviewPanels(meta).length > 0;
  const extensions = classifyExtensions(meta, unitTypes);

  const entries: OverviewModuleEntry[] = [
    { id: 'core.jumps', source: 'core', role: 'core', label: '核心入口', active: true },
    { id: 'core.space', source: 'core', role: 'core', label: '內容版圖', active: data.zones.length > 0 },
    { id: 'core.catalog', source: 'core', role: 'core', label: '分類圖錄', active: true },
    { id: 'core.keyDocs', source: 'core', role: 'core', label: '核心文件', active: true },
    { id: 'core.inbox', source: 'core', role: 'core', label: '待你確認', active: true },
    { id: 'core.pulse', source: 'core', role: 'core', label: '健康與變更', active: true },
    { id: 'plugin.judging', source: 'plugin', role: 'workbench', label: meta.judging.label ?? '檔案判讀', active: hasJudging },
    { id: 'pack.units', source: 'pack', role: 'workbench', label: unitTypes[0]?.label ?? '專案單元', active: hasUnits },
    { id: 'plugin.assistant', source: 'plugin', role: 'workbench', label: meta.assistants[0]?.label ?? '專案助理', active: hasAssistant },
    { id: 'plugin.panels', source: 'plugin', role: 'widget', label: '外掛元件', active: hasOverviewPanels },
    { id: 'plugin.extensions', source: 'plugin', role: 'headless', label: '已啟用擴充', active: extensions.length > 0 },
  ];

  const active = entries.filter(item => item.active);
  const activeIds = new Set(active.map(item => item.id));
  return { entries, activeIds, extensions };
}

const orderStorageKey = (repoRoot: string) => `repograph.overview.order:${repoRoot}`;
const knownCardIds = new Set<string>(defaultCardOrder);

export function loadCardOrder(repoRoot: string): OverviewCardId[] {
  try {
    const raw = localStorage.getItem(orderStorageKey(repoRoot));
    if (!raw) return [...defaultCardOrder];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...defaultCardOrder];
    const valid = parsed.filter((id): id is OverviewCardId => typeof id === 'string' && knownCardIds.has(id));
    const unique = [...new Set(valid)];
    for (const id of defaultCardOrder) {
      if (!unique.includes(id)) unique.push(id);
    }
    return unique;
  } catch {
    return [...defaultCardOrder];
  }
}

export function saveCardOrder(repoRoot: string, order: readonly OverviewCardId[]) {
  try {
    localStorage.setItem(orderStorageKey(repoRoot), JSON.stringify(order));
  } catch {}
}

export function resetCardOrder(repoRoot: string): OverviewCardId[] {
  try {
    localStorage.removeItem(orderStorageKey(repoRoot));
  } catch {}
  return [...defaultCardOrder];
}

export function isCustomCardOrder(order: readonly OverviewCardId[]): boolean {
  return defaultCardOrder.some((id, index) => order[index] !== id);
}

export function moveCardInOrder(order: readonly OverviewCardId[], fromId: OverviewCardId, toId: OverviewCardId): OverviewCardId[] {
  if (fromId === toId) return [...order];
  const next = [...order];
  const from = next.indexOf(fromId);
  const to = next.indexOf(toId);
  if (from < 0 || to < 0) return next;
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  return next;
}

export function stepCardInOrder(order: readonly OverviewCardId[], visibleIds: readonly OverviewCardId[], id: OverviewCardId, delta: -1 | 1): OverviewCardId[] {
  const index = visibleIds.indexOf(id);
  const target = visibleIds[index + delta];
  if (index < 0 || !target) return [...order];
  return moveCardInOrder(order, id, target);
}

export interface CoreJumpItem {
  id: 'assets' | 'docs' | 'tree' | 'hygiene' | 'git';
  label: string;
  metric: string;
  detail: string;
  to: string;
  empty?: boolean;
}

export function buildCoreJumps(data: OverviewData, taxonomy: Taxonomy | null): CoreJumpItem[] {
  const media = data.totals.kinds.image + data.totals.kinds.model + data.totals.kinds.video + data.totals.kinds.audio;
  const docs = data.totals.kinds.doc;
  const code = data.totals.kinds.code + data.totals.kinds.data;
  const issues = data.health.broken_refs + data.health.format_mismatches + (data.health.duplicate_groups ?? 0);
  const findings = [
    data.health.broken_refs ? `${number.format(data.health.broken_refs)} 處斷鏈` : '',
    data.health.format_mismatches ? `${number.format(data.health.format_mismatches)} 處格式異常` : '',
    data.health.duplicate_groups ? `${number.format(data.health.duplicate_groups)} 組重複` : '',
  ].filter(Boolean);
  const assetPending = taxonomy?.counts.assets.suggested ?? 0;
  const docUnjudged = taxonomy?.counts.docs.none ?? 0;

  const assetsJump: CoreJumpItem = {
    id: 'assets',
    label: '資產畫廊',
    metric: `${number.format(media)} 件`,
    empty: media === 0,
    detail: assetPending > 0 ? `${number.format(assetPending)} 待確認` : `${number.format(taxonomy?.assets.length ?? 0)} 個分類`,
    to: href('assets'),
  };
  const docsJump: CoreJumpItem = {
    id: 'docs',
    label: '文件書架',
    metric: `${number.format(docs)} 份`,
    empty: docs === 0,
    detail: docUnjudged > 0 ? `${number.format(docUnjudged)} 份未分類` : `${number.format(data.project.key_docs.length)} 份核心文件`,
    to: href('docs'),
  };
  const treeJump: CoreJumpItem = {
    id: 'tree',
    label: '專案結構',
    metric: `${number.format(data.zones.length)} 分區`,
    empty: data.zones.length === 0,
    detail: code > 0 ? `${number.format(code)} 程式與資料檔` : `${number.format(data.totals.files)} 檔案`,
    to: href('tree'),
  };
  const hygieneJump: CoreJumpItem = {
    id: 'hygiene',
    label: '健檢與清理',
    metric: issues > 0 ? `${number.format(issues)} 項異常` : '狀態良好',
    detail: findings.join(' · ') || '無異常回報',
    to: href('hygiene'),
  };

  if (media >= 8 && media * 10 >= data.totals.files) {
    return [assetsJump, docsJump, treeJump, hygieneJump];
  }
  return [treeJump, docsJump, assetsJump, hygieneJump];
}
