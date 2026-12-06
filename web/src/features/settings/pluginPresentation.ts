import type { PluginDetail, PluginPermission, PluginPoint } from '@contract';

const features: Record<PluginPoint, string> = {
  judge: '判讀模型', previewer: '檔案預覽', importer: '匯入資料', panel: '檔案頁或審閱台面板', file_action: '操作所選檔案',
};
export const permissionLabels: Record<PluginPermission['kind'], string> = { read: '讀取內容', network: '連線對象', cost: '可能費用' };
export const isJudge = (p: PluginDetail) => p.extensions.some(e => e.point === 'judge');
export const featureNames = (p: PluginDetail) => p.extensions.map(e => features[e.point] + (e.point === 'judge' ? '' : '（尚未開放）')).join('、');
export function settingsView(params: URLSearchParams) {
  if (params.get('section') === 'about') return 'about';
  return params.get('section') === 'models' || params.has('tool') ? 'models' : 'plugins';
}
export function chooseJudge(installed: PluginDetail[], requested: string | null) {
  const enabled = (p: PluginDetail) => p.enabled && isJudge(p);
  return (requested && installed.find(p => p.id === requested && enabled(p))) || installed.find(enabled);
}
export function pluginStatus(p: PluginDetail) {
  if (!p.enabled) return p.recommended ? '建議啟用' : '未啟用';
  if (p.last_result && !p.last_result.ok) return '需要處理';
  return isJudge(p) ? '已啟用' : '功能尚未開放';
}
