import { t } from '../i18n';
import { useMemo } from 'react';
import type { AssetItem, SetDetail } from '@contract';
import { categoryPath } from './taxonomy';
import type { CategoryIndex } from './taxonomy';

export function SetIdentity({ set, categories }: { set: SetDetail; categories: CategoryIndex }) {
  const topics = useMemo(() => {
    const others = new Map<string, number>();
    for (const item of set.items) if (item.category && item.category !== set.category) others.set(item.category, (others.get(item.category) ?? 0) + 1);
    return [...others];
  }, [set.items, set.category]);
  return <dl className="dossier-identity"><div><dt>{t.shared.general.setCategory}</dt><dd>{categoryPath(categories, set.category)}</dd></div>
    {topics.length > 0 && <div><dt>{t.shared.setIdentity.memberCategories}</dt><dd>{topics.map(([id, count]) => <span key={id}>{t.shared.setIdentity.categoryItemCount(categoryPath(categories, id), count)}</span>)}</dd></div>}
  </dl>;
}

export function AssetTags({ item }: { item: Pick<AssetItem, 'tags'> }) {
  return item.tags.length ? <ul className="dossier-tags" aria-label={t.shared.setIdentity.assetTags}>{item.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null;
}
