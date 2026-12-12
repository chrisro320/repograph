export function isGalleryBackground(target: Element | null) {
  return !!target && (target.matches('.wall-host') || !!target.closest('.gallery-scroller, .gallery-selection-bar')) &&
    !target.closest('.gallery-folder-region, .plate-cell, a, button, input, textarea, select, [contenteditable], [role="button"], [role="menu"]');
}

export function expandedSetTarget<T extends { path: string }>(target: Element | null, items: readonly T[]):
  { kind: 'set' } | { kind: 'member'; item: T } | { kind: 'native' } {
  if (target?.closest('button, input, select, textarea') && !target.closest('.set-hover-actions')) return { kind: 'native' };
  const path = target?.closest('[data-set-hover-member]')?.getAttribute('data-set-hover-member');
  if (!path) return { kind: 'set' };
  const item = items.find(candidate => candidate.path === path);
  return item ? { kind: 'member', item } : { kind: 'native' };
}
