export type PathKind = 'plugin' | 'folder' | 'program';

declare global { interface Window { repographPickPath?: (kind: PathKind) => Promise<string | null> } }

export const pathPicker = typeof window === 'undefined' ? undefined : window.repographPickPath;
