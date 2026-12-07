import type { PluginDetail, PluginPermission, PluginPoint } from '@contract';

const features: Record<PluginPoint, string> = {
  judge: '判讀模型', extractor: '內容擷取', previewer: '檔案預覽', panel: '檔案頁或審閱台面板', check: '專案健檢', file_action: '操作所選檔案', importer: '匯入資料', workbench: '工作臺', assistant: '專案助理',
};
export const permissionLabels: Record<PluginPermission['kind'], string> = { read: '讀取內容', network: '連線對象', cost: '可能費用', exec: '執行本機程式', gpu: '使用顯示卡', stage_write: '寫入暫存區' };
export const isJudge = (p: PluginDetail) => p.extensions.some(e => e.point === 'judge');
const pending = (point: PluginPoint) => point === 'workbench';
export const featureNames = (p: PluginDetail) => p.extensions.map(e => features[e.point] + (pending(e.point) ? '（尚未開放）' : '')).join('、');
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
  return p.extensions.every(e => pending(e.point)) ? '功能尚未開放' : '已啟用';
}
