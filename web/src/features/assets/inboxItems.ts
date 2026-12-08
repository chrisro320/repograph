import type { AssetItem, DocSummary, SetSummary, Suggestion } from '@contract';
import type { api, AssetQuery, SetQuery } from '../../api';
import { maturityLabels } from '../../shared/documentMaturity';
import { changedContentLabel } from '../../shared/format';
import { reviewQuery } from '../../shared/inboxCounts';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';

export type Queue = 'assets' | 'docs' | 'review';
export type Decision = 'accept' | 'dismiss';
export interface InboxRow {
  kind: 'set' | 'suggestion' | 'review'; id: string; title: string; context: string; reason: string; media?: AssetItem;
}
export const queues = { assets: '素材建議', docs: '文件建議', review: '待審素材' };
export const inboxPageSize = 12;
export const inboxSplitQuery = '(min-width: 1180px)';
export const proposedSetsArgs: [SetQuery] = [{ state: 'proposed' }];

export function requestedInboxQueue(params: URLSearchParams): Queue | undefined {
  const queue = params.get('queue');
  if (queue === 'assets' || queue === 'docs' || queue === 'review') return queue;
}

export function defaultInboxQueue(counts: Record<Queue, number> | null): Queue {
  return counts && !counts.assets ? counts.docs ? 'docs' : counts.review ? 'review' : 'assets' : 'assets';
}

export function inboxListQuery(params: URLSearchParams, queue: Queue) {
  const category = queue === 'review' ? '' : params.get('category') ?? '';
  const page = Math.max(0, Number.parseInt(params.get('page') ?? '0') || 0);
  const suggestions: AssetQuery = { suggested: true, sets: 'collapse', include_noise: false, suggestion: category || undefined };
  const assets: [AssetQuery] | null = queue === 'docs' ? null : [
    { ...(queue === 'review' ? reviewQuery : suggestions), limit: inboxPageSize, offset: page * inboxPageSize },
  ];
  return { category, page, suggestions, assets };
}

export function inboxItemAddress(params: URLSearchParams) {
  const set = params.get('set') ?? '';
  const path = params.get('path') ?? '';
  const preview = params.get('preview') || null;
  return { set, path, preview, expanded: !!preview && (!!path || !!set), inSet: !!set && (!!path || !!preview) };
}

export const decisions = { set: ['整套核准', '解散提案'], suggestion: ['接受建議', '忽略'], review: ['通過', '退修'] };
const skipped = { no_suggestion: '已沒有這筆建議', unknown_category: '建議的類別已不存在', not_found: '找不到檔案' };

export function proposal(s: Suggestion, categories: CategoryIndex) {
  const details = [s.category && categoryPath(categories, s.category), s.maturity && maturityLabels[s.maturity], ...s.tags].filter(Boolean);
  return details.length ? details.join(' · ') : s.needs_vision ? '需要看圖判讀' : '未提出類別變更';
}

export function inboxAssetSuggestion(item: AssetItem, sets: ReadonlyMap<string, SetSummary> | undefined) {
  return item.set ? sets?.get(item.set.id) ?? null : item.suggestion;
}

export function assetRow(item: AssetItem, queue: Queue, categories: CategoryIndex, sets: ReadonlyMap<string, SetSummary>): InboxRow | null {
  if (queue === 'review') return { kind: 'review', id: item.path, title: item.name,
    context: item.content_changed ? changedContentLabel : '等待審閱', reason: item.path, media: item };
  const suggestion = inboxAssetSuggestion(item, sets);
  if (!suggestion) return null;
  if ('id' in suggestion) {
    return { kind: 'set', id: suggestion.id, title: suggestion.title, media: item,
      context: `${suggestion.size} 件一組${suggestion.category ? ` · ${categoryPath(categories, suggestion.category)}` : ''}`, reason: suggestion.reason };
  }
  return { kind: 'suggestion', id: item.path, title: item.name,
    context: proposal(suggestion, categories), reason: suggestion.reason, media: item };
}
export function docTitle(doc: Pick<DocSummary, 'path' | 'title'>) {
  const parts = doc.path.split('/');
  return doc.title === parts.at(-1) && parts.length > 1 ? `${parts.at(-2)} / ${doc.title}` : doc.title;
}
export function docRow(doc: DocSummary, categories: CategoryIndex): InboxRow | null {
  if (!doc.suggestion) return null;
  return { kind: 'suggestion', id: doc.path, title: docTitle(doc),
    context: proposal(doc.suggestion, categories), reason: doc.suggestion.reason || doc.excerpt };
}
export async function decide(client: Pick<typeof api, 'confirmSet' | 'deleteSet' | 'patchAsset' | 'acceptSuggestions' | 'dismissSuggestions'>,
  row: Pick<InboxRow, 'kind' | 'id'>, action: Decision, revision: string) {
  if (row.kind === 'set') return action === 'accept' ? client.confirmSet(row.id, {}, revision) : client.deleteSet(row.id, revision);
  if (row.kind === 'review') return client.patchAsset(row.id, { status: action === 'accept' ? 'approved' : 'rejected' }, revision);
  const result = await (action === 'accept' ? client.acceptSuggestions : client.dismissSuggestions)([row.id], revision);
  const first = result.item.skipped[0];
  if (first) throw new Error(skipped[first.reason]);
  return result;
}
