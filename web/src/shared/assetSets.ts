import type { SetDetail, SetRole, Suggestion } from '@contract';

export const roleLabels: Record<SetRole, string> = {
  concept: '概念圖', render: '渲染', screenshot: '實機截圖', wireframe: '線框', reference: '比對／參考',
  model: '模型', texture: '貼圖', video: '影片', audio: '音訊', image: '其他圖片',
};
export const roleOrder = Object.keys(roleLabels) as SetRole[];

type Member = SetDetail['items'][number];
export function membersByRole<T extends Pick<Member, 'role'>>(items: readonly T[]) {
  const groups = new Map<SetRole, T[]>();
  for (const item of items) {
    const previous = groups.get(item.role);
    if (previous) previous.push(item);
    else groups.set(item.role, [item]);
  }
  return roleOrder.flatMap(role => {
    const members = groups.get(role);
    return members ? [{ role, members }] : [];
  });
}

export function isSetException(suggestion: Suggestion | null, category: string | null): suggestion is Suggestion {
  return suggestion !== null && suggestion.category !== category;
}

export interface SetException { path: string; name: string; suggestion: Suggestion }
export function setExceptions({ category, items }: Pick<SetDetail, 'category' | 'items'>): SetException[] {
  return items.flatMap(({ path, name, suggestion }) => isSetException(suggestion, category) ? [{ path, name, suggestion }] : []);
}

export function exceptionsByCategory(exceptions: readonly SetException[]) {
  const categories = new Map<string | null, SetException[]>();
  for (const item of exceptions) {
    const category = item.suggestion.category;
    const members = categories.get(category);
    if (members) members.push(item);
    else categories.set(category, [item]);
  }
  return [...categories].sort((a, b) => b[1].length - a[1].length);
}
