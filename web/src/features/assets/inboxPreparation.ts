import type { AssetItem, DocSummary, SetSummary } from '@contract';
import { currentMeta, loadRead } from '../../api';
import { inboxCounts, reviewCountArgs } from '../../shared/inboxCounts';
import { prepareMediaThumbnail } from './galleryPreparation';
import { prepareInboxItem } from './inboxItemPreparation';
import { defaultInboxQueue, inboxAssetSuggestion, inboxItemAddress, inboxListQuery, inboxPageSize, inboxSplitQuery, proposedSetsArgs, requestedInboxQueue } from './inboxItems';
import type { Queue } from './inboxItems';
import { categoryMatches } from '../../shared/taxonomy';

export async function prepareInbox(params: URLSearchParams, repoRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const meta = currentMeta();
  if (params.get('queue') === 'disputes' && meta && !meta.read_only && meta.judging.classify) {
    const page = Math.max(0, Number.parseInt(params.get('page') ?? '0', 10) || 0);
    await Promise.allSettled([
      loadRead('planned', []), loadRead('taxonomy', []), loadRead('judgeDisputes', [{ limit: inboxPageSize, offset: page * inboxPageSize }]),
    ]);
    return;
  }
  await Promise.allSettled([loadRead('planned', [])]);
  if (signal.aborted) return;

  const counts = Promise.allSettled([loadRead('taxonomy', []), loadRead('assets', reviewCountArgs)]);
  let queue = requestedInboxQueue(params);
  if (!queue) {
    const [taxonomy, review] = await counts;
    queue = defaultInboxQueue(taxonomy.status === 'fulfilled' && review.status === 'fulfilled'
      ? inboxCounts(taxonomy.value, review.value.total) : null);
  }
  if (signal.aborted) return;

  const { assets: args, category, page } = inboxListQuery(params, queue);
  const item = inboxItemAddress(params);
  const assets = args ? loadRead('assets', args) : undefined;
  const proposed = queue === 'assets' ? loadRead('sets', proposedSetsArgs) : undefined;
  const docs = queue === 'docs' ? loadRead('docs', []) : undefined;
  const sets = proposed && proposed.then(list => new Map(list.items.map(set => [set.id, set])));
  const thumbnails = assets && Promise.all([assets, sets]).then(([list, byId]) => {
    if (signal.aborted) return;
    return Promise.allSettled(list.items.map(asset => queue === 'review' || inboxAssetSuggestion(asset, byId)
      ? prepareMediaThumbnail(asset, 160, repoRoot, signal) : undefined));
  });
  const opened: Promise<{ set?: string; path?: string; expanded?: boolean } | undefined> = item.set || item.path ? Promise.resolve(item) : Promise.all([assets, sets, docs]).then(([list, byId, docList]) =>
    firstItem(queue, list?.items, byId, docList?.docs, category, page));
  const detail = opened.then(async address => { if (address) await prepareInboxItem(queue, address, true, repoRoot, signal); });
  await Promise.allSettled([
    counts, assets, proposed, docs, thumbnails, detail,
    item.inSet ? loadRead('set', [item.set]) : undefined,
  ]);
}

function firstItem(queue: Queue, assets: AssetItem[] | undefined, sets: ReadonlyMap<string, SetSummary> | undefined,
  docs: DocSummary[] | undefined, category: string, page: number) {
  if (!window.matchMedia(inboxSplitQuery).matches) return undefined;
  if (queue === 'docs') {
    const doc = docs?.filter(doc => doc.suggestion && (!category || categoryMatches(doc.suggestion.category, category)))[page * inboxPageSize];
    return doc && { path: doc.path };
  }
  for (const asset of assets ?? []) {
    if (queue === 'review') return { path: asset.path };
    const suggestion = inboxAssetSuggestion(asset, sets);
    if (suggestion) return 'id' in suggestion ? { set: suggestion.id } : { path: asset.path };
  }
}
