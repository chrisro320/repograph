import { useMemo } from 'react';
import type { AssetItem, SetDetail } from '@contract';
import { categoryPath } from './taxonomy';
import type { CategoryIndex } from './taxonomy';

/** Only relationships actually present in the catalog, not proposed tags or inferred memberships. */
export function SetIdentity({ set, categories }: { set: SetDetail; categories: CategoryIndex }) {
  const topics = useMemo(() => {
    const others = new Map<string, number>();
    for (const item of set.items) if (item.category && item.category !== set.category) others.set(item.category, (others.get(item.category) ?? 0) + 1);
    return [...others];
  }, [set.items, set.category]);
  return <dl className="dossier-identity"><div><dt>素材組類別</dt><dd>{categoryPath(categories, set.category)}</dd></div>
    {topics.length > 0 && <div><dt>成員另屬</dt><dd>{topics.map(([id, count]) => <span key={id}>{categoryPath(categories, id)}（{count}）</span>)}</dd></div>}
  </dl>;
}

export function AssetTags({ item }: { item: Pick<AssetItem, 'tags'> }) {
  return item.tags.length ? <ul className="dossier-tags" aria-label="素材標籤">{item.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null;
}
