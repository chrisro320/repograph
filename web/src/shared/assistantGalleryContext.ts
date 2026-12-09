interface GallerySelectionSource {
  snapshot(): { draft: { paths: ReadonlySet<string> } | null };
  subscribe(listener: () => void): () => void;
}

const empty: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let active: GallerySelectionSource | null = null;

function changed() {
  for (const listener of listeners) listener();
}

export function registerAssistantGallerySelection(selection: GallerySelectionSource) {
  active = selection;
  const unsubscribe = selection.subscribe(() => { if (active === selection) changed(); });
  changed();
  return () => {
    unsubscribe();
    if (active !== selection) return;
    active = null;
    changed();
  };
}

export function subscribeAssistantGallerySelection(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function assistantGallerySelection() {
  return active?.snapshot().draft?.paths ?? empty;
}
