import type { JudgeModel, JudgeToolConfig, JudgeToolUpdate } from '@contract';

export function moveModel(order: string[], id: string, to: number) {
  const from = order.indexOf(id);
  if (from < 0 || to < 0 || to >= order.length || from === to) return order;
  const next = order.slice();
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}
export function sameOrder(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, i) => id === right[i]);
}
export function availableModels(models: JudgeModel[], order: string[], term: string) {
  const needle = term.trim().toLocaleLowerCase();
  const used = new Set(order);
  return models.filter(m => !used.has(m.id) && `${m.label} ${m.id} ${m.api} ${m.is_free ? '免費' : '付費'}`.toLocaleLowerCase().includes(needle));
}
export function changeOrder(saved: JudgeToolConfig, order: string[]): JudgeToolUpdate {
  return { model_order: order, expected_order: saved.model_order };
}

/** One undo step survives leaving/reopening settings in this tab. Never undo a different saved order. */
export function readUndo(tool: string, current: string[]): string[] | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(`repograph.tool-undo.${tool}`) ?? 'null');
    if (Array.isArray(value?.after) && sameOrder(value.after, current) && Array.isArray(value.before)
      && value.before.length && value.before.every((id: unknown) => typeof id === 'string')) return value.before;
  } catch { /* Tab storage is optional. */ }
  return null;
}
export function rememberUndo(tool: string, before: string[] | null, after: string[]) {
  try {
    const key = `repograph.tool-undo.${tool}`;
    if (before) sessionStorage.setItem(key, JSON.stringify({ before, after }));
    else sessionStorage.removeItem(key);
  } catch { /* The current screen still keeps its in-memory undo. */ }
}
