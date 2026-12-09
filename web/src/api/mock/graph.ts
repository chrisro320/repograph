import { RequestError } from '../client';
import type { Client } from '../client';

const unavailable = () => Promise.reject(new RequestError(409, 'unavailable', '示範資料還沒有模組圖、影響範圍與文件過期資料。'));

export const graphMethods: Pick<Client, 'modules' | 'impact' | 'drift' | 'saveModuleGroup' | 'deleteModuleGroup' | 'saveBoundaryRule' | 'deleteBoundaryRule' | 'dismissDrift' | 'rewriteDrift'> = {
  modules: unavailable,
  impact: unavailable,
  drift: unavailable,
  saveModuleGroup: unavailable,
  deleteModuleGroup: unavailable,
  saveBoundaryRule: unavailable,
  deleteBoundaryRule: unavailable,
  dismissDrift: unavailable,
  rewriteDrift: unavailable,
};
