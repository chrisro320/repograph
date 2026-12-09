import { useEffect, useSyncExternalStore } from 'react';
import { useMeta } from '../api/hooks';
import { parseHash } from '../routes';

export type VisitKind = 'doc' | 'asset' | 'set';
export interface Visit { kind: VisitKind; id: string; title: string; hash: string; thumb?: string; mtime?: string }
type Identity = Pick<Visit, 'kind' | 'id'>;

const prefix = 'repograph.recent.';
const kept = 12;
const kinds: Record<string, true> = { doc: true, asset: true, set: true };

function isVisit(value: unknown): value is Visit {
  if (!value || typeof value !== 'object') return false;
  const visit = value as Record<string, unknown>;
  return typeof visit.kind === 'string' && !!kinds[visit.kind] && typeof visit.id === 'string' && typeof visit.title === 'string'
    && typeof visit.hash === 'string' && visit.hash.startsWith('#/')
    && (visit.thumb === undefined || typeof visit.thumb === 'string') && (visit.mtime === undefined || typeof visit.mtime === 'string');
}

export function readVisits(root: string, storage: Pick<Storage, 'getItem'> = localStorage): Visit[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(prefix + root) ?? '[]');
    return Array.isArray(saved) ? saved.filter(isVisit) : [];
  } catch {
    return [];
  }
}

export function rememberVisit(root: string, visit: Visit, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  const rest = readVisits(root, storage).filter(item => item.kind !== visit.kind || item.id !== visit.id);
  try { storage.setItem(prefix + root, JSON.stringify([visit, ...rest].slice(0, kept))); } catch {}
}

export function routeVisit(hash: string): Identity | null {
  const { view, params } = parseHash(hash);
  if (view === 'docs') {
    const path = params.get('path');
    return path ? { kind: 'doc', id: path } : null;
  }
  if (view !== 'assets' && view !== 'inbox') return null;
  const path = params.get('path'), set = params.get('set'), preview = params.get('preview');
  if (path) return { kind: 'asset', id: path };
  if (set && preview && preview !== '1') return { kind: 'asset', id: preview };
  return set ? { kind: 'set', id: set } : null;
}

export function returnableVisits(visits: readonly Visit[], hash: string) {
  const shown = routeVisit(hash);
  return visits.filter(visit => visit.hash !== hash && (visit.kind !== shown?.kind || visit.id !== shown.id));
}

function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

const currentHash = () => window.location.hash;

export function useVisit(visit: Omit<Visit, 'hash'> | null) {
  const root = useMeta().meta?.repo_root;
  const hash = useSyncExternalStore(subscribeHash, currentHash, currentHash);
  const kind = visit?.kind, id = visit?.id, title = visit?.title, thumb = visit?.thumb, mtime = visit?.mtime;
  useEffect(() => {
    if (!root || !kind || !id || !title) return;
    const shown = routeVisit(hash);
    if (shown?.kind === kind && shown.id === id) rememberVisit(root, { kind, id, title, hash, thumb, mtime });
  }, [root, kind, id, title, hash, thumb, mtime]);
}
