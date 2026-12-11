import { t } from '../../i18n';
import type { PackSource, PackState, PluginDetail, PluginPermission, PluginPoint } from '@contract';

const features: Record<PluginPoint, string> = {
  judge: t.settings.aiClassificationModel, extractor: t.settings.contentExtraction, previewer: t.settings.filePreview, panel: t.settings.filePageOrReviewWorkbenchPanel, check: t.settings.projectHealthCheck, file_action: t.settings.operateOnSelectedFiles, importer: t.settings.importData, workbench: t.settings.workbench, assistant: t.settings.projectAssistant,
};
export const permissionLabels: Record<Exclude<PluginPermission['kind'], 'cost'>, string> = { read: t.settings.readContent, network: t.settings.networkTargets, exec: t.settings.runLocalPrograms, gpu: t.settings.useGraphicsCard, stage_write: t.settings.writeToStagingArea };
export const isJudge = (p: PluginDetail) => p.extensions.some(e => e.point === 'judge');
const pending = (point: PluginPoint) => point === 'workbench';
export const featureNames = (p: PluginDetail) => t.settings.featureList(p.extensions.map(e => pending(e.point) ? t.settings.pendingFeature(features[e.point]) : features[e.point]));
export function settingsView(params: URLSearchParams) {
  const section = params.get('section');
  if (section === 'about' || section === 'appearance') return section;
  return params.get('section') === 'models' || params.has('tool') ? 'models' : 'plugins';
}
export function chooseJudge(installed: PluginDetail[], requested: string | null) {
  const enabled = (p: PluginDetail) => p.enabled && isJudge(p);
  return (requested && installed.find(p => p.id === requested && enabled(p))) || installed.find(enabled);
}
export function pluginStatus(p: PluginDetail) {
  if (!p.enabled) return p.recommended ? t.settings.recommended : t.settings.notEnabled;
  if (p.last_result && !p.last_result.ok) return t.settings.needsAttention;
  return p.extensions.every(e => pending(e.point)) ? t.settings.featureNotYetAvailable : t.settings.enabled;
}
export function packStatus(p: PackState, on: boolean, applying: boolean) {
  if (applying) return t.settings.applying;
  return on ? t.settings.enabled : p.suggested ? t.settings.recommended : t.settings.notEnabled;
}
const sources: Record<PackSource, string> = { config: t.settings.rulePackNextToConfiguration, project: t.settings.projectRulePack, user: t.settings.yourRulePacks, bundled: t.settings.bundledRulePack };
export const packSource = (p: PackState) => sources[p.source];
export function packOrigin(p: PackState, packs: PackState[]) {
  if (p.required_by.length) {
    const parents = t.settings.quotedList(p.required_by.map(name => packs.find(item => item.name === name)?.label ?? name));
    return t.settings.requiredByPacks(parents);
  }
  return t.settings.packOriginText(p.project_default, p.choice, p.suggested && !p.enabled);
}
