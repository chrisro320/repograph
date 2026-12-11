import type { PackSource, PackState, PluginDetail, PluginPermission, PluginPoint } from '@contract';

const features: Record<PluginPoint, string> = {
  judge: '判讀模型', extractor: '內容擷取', previewer: '檔案預覽', panel: '檔案頁或審閱台面板', check: '專案健檢', file_action: '操作所選檔案', importer: '匯入資料', workbench: '工作臺', assistant: '專案助理',
};
export const permissionLabels: Record<Exclude<PluginPermission['kind'], 'cost'>, string> = { read: '讀取內容', network: '連線對象', exec: '執行本機程式', gpu: '使用顯示卡', stage_write: '寫入暫存區' };
export const isJudge = (p: PluginDetail) => p.extensions.some(e => e.point === 'judge');
const pending = (point: PluginPoint) => point === 'workbench';
export const featureNames = (p: PluginDetail) => p.extensions.map(e => features[e.point] + (pending(e.point) ? '（尚未開放）' : '')).join('、');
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
  if (!p.enabled) return p.recommended ? '建議啟用' : '未啟用';
  if (p.last_result && !p.last_result.ok) return '需要處理';
  return p.extensions.every(e => pending(e.point)) ? '功能尚未開放' : '已啟用';
}
export function packStatus(p: PackState, on: boolean, applying: boolean) {
  if (applying) return '正在套用…';
  return on ? '已啟用' : p.suggested ? '建議啟用' : '未啟用';
}
const sources: Record<PackSource, string> = { config: '設定檔旁的規則包', project: '專案內的規則包', user: '你的規則包', bundled: '附帶規則包' };
export const packSource = (p: PackState) => sources[p.source];
export function packOrigin(p: PackState, packs: PackState[]) {
  if (p.required_by.length) {
    const parents = p.required_by.map(name => `「${packs.find(item => item.name === name)?.label ?? name}」`).join('、');
    return `${parents}需要它，先停用${parents}才能關閉。`;
  }
  const project = `專案設定${p.project_default ? '啟用' : '未啟用'}`;
  if (p.choice !== null) return `${project}，已依你的選擇${p.choice ? '啟用' : '停用'}。`;
  return p.suggested && !p.enabled ? `${project}；這個專案有相符的檔案。` : `${project}。`;
}
