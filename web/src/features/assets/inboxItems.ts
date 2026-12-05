import type { AssetItem, DocSummary, SetSummary, Suggestion } from '@contract';
import type { api } from '../../api';
import { href } from '../../routes';
import { maturityLabels } from '../../shared/documentMaturity';
import { changedContentLabel } from '../../shared/format';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';

export type Queue = 'assets' | 'docs' | 'review';
export type Decision = 'accept' | 'dismiss';
export interface InboxRow {
  kind: 'set' | 'suggestion' | 'review'; id: string; title: string; href: string; context: string; reason: string; media?: AssetItem;
}
export const queues = { assets: '素材建議', docs: '文件建議', review: '待審素材' };
export const decisions = { set: ['整套核准', '解散提案'], suggestion: ['接受建議', '忽略'], review: ['通過', '退回'] };
const skipped = { no_suggestion: '已沒有這筆建議', unknown_category: '建議的類別已不存在', not_found: '找不到檔案' };

function proposal(s: Suggestion, categories: CategoryIndex) {
  const details = [s.category && categoryPath(categories, s.category), s.maturity && maturityLabels[s.maturity], ...s.tags].filter(Boolean);
  return details.length ? details.join(' · ') : s.needs_vision ? '需要看圖判讀' : '未提出類別變更';
}

export function assetRow(item: AssetItem, queue: Queue, categories: CategoryIndex, sets: ReadonlyMap<string, SetSummary>, scope = ''): InboxRow | null {
  if (queue === 'review') return { kind: 'review', id: item.path, title: item.name, href: href('assets', { path: item.path, status: 'in_review' }),
    context: item.content_changed ? changedContentLabel : '等待審閱', reason: item.path, media: item };
  const pending = { suggested: '1', suggestion: scope, sort: 'path' };
  if (item.set) {
    const set = sets.get(item.set.id);
    if (!set) return null;
    return { kind: 'set', id: set.id, title: set.title, href: href('assets', { ...pending, set: set.id }), media: item,
      context: `${set.size} 件一組${set.category ? ` · ${categoryPath(categories, set.category)}` : ''}`, reason: set.reason };
  }
  return item.suggestion && { kind: 'suggestion', id: item.path, title: item.name, href: href('assets', { ...pending, path: item.path }),
    context: proposal(item.suggestion, categories), reason: item.suggestion.reason, media: item };
}
export function docRow(doc: DocSummary, categories: CategoryIndex): InboxRow | null {
  if (!doc.suggestion) return null;
  const parts = doc.path.split('/');
  const title = doc.title === parts.at(-1) && parts.length > 1 ? `${parts.at(-2)} / ${doc.title}` : doc.title;
  return { kind: 'suggestion', id: doc.path, title, href: href('docs', { path: doc.path }),
    context: proposal(doc.suggestion, categories), reason: doc.suggestion.reason || doc.excerpt };
}

export async function decide(client: Pick<typeof api, 'confirmSet' | 'deleteSet' | 'patchAsset' | 'acceptSuggestions' | 'dismissSuggestions'>,
  row: InboxRow, action: Decision, revision: string) {
  if (row.kind === 'set') return action === 'accept' ? client.confirmSet(row.id, {}, revision) : client.deleteSet(row.id, revision);
  if (row.kind === 'review') return client.patchAsset(row.id, { status: action === 'accept' ? 'approved' : 'rejected' }, revision);
  const result = await (action === 'accept' ? client.acceptSuggestions : client.dismissSuggestions)([row.id], revision);
  const first = result.item.skipped[0];
  if (first) throw new Error(skipped[first.reason]);
  return result;
}
