import type { AgentPolicy, EffectiveStatus, FileKind, RefMatch, ZoneRole } from '@contract';

export const roles = { canonical: '正式文件區', production: '正式素材', experiment: '探索實驗', code: '程式工程', tool: '開發工具',
  ephemeral: '暫存產物', archive: '封存歸檔' } satisfies Record<ZoneRole, string>;
export const policies = { read_first: '優先閱讀', read_on_demand: '按需閱讀', write_here: '主要工作區', ignore_by_default: '預設隱藏' } satisfies Record<AgentPolicy, string>;
export const kinds = { image: '圖片', model: '模型', video: '影片', audio: '音訊', doc: '文件', code: '程式', data: '資料', other: '其他' } satisfies Record<FileKind, string>;
export const statuses = { planned: '待生', unreviewed: '未審閱', draft: '草稿', in_review: '待審', approved: '已通過', rejected: '退修', archived: '已封存' } satisfies Record<EffectiveStatus, string>;
export const changedContentLabel = '內容已變，待複核';
export const refMatches = { exact: '直接引用', via_dir: '經資料夾', inside: '指向子項' } satisfies Record<RefMatch, string>;
export const orphanLabels = { silent: '已分析來源中未發現引用', indirect: '僅被資料夾或過程檔提到' } as const;
export const number = new Intl.NumberFormat('zh-TW');
export const shortDate = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium' });
export const fullDate = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short' });
/** Local calendar day (YYYY-MM-DD) of an ISO timestamp, for grouping by the day the reader sees. */
export const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA');

const units = ['B', 'KB', 'MB', 'GB', 'TB'];
export function bytes(value: number) {
  const unit = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(value || 1) / Math.log(1024))));
  return `${value === 0 ? '0' : (value / 1024 ** unit).toLocaleString('en', { maximumFractionDigits: unit ? 1 : 0 })} ${units[unit]}`;
}
