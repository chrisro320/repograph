import { href, parseHash } from '../routes';

export interface SearchPlace { text: string; settled: boolean; active: number; top: number }
export interface Place {
  top: number;
  left: number;
  panes: [string, number, number, number][];
  open: number[];
  focus?: { href: string; index: number };
  tab?: string;
  refs?: Record<string, number>;
  shelf?: { text: string; settled: boolean; focused: boolean };
  search?: SearchPlace;
  assistant?: boolean;
}
interface Source { hash: string; key?: string; overlay?: 'search' | 'assistant' | 'shelf' }
export interface SourceEntry { project: string; hash: string; source?: Source; place?: Place }

interface Travel extends EventTarget {
  currentEntry?: { key: string; index: number };
  entries(): { key: string; url: string }[];
}
const validRoute = (hash: string) => typeof hash === 'string' && hash.split('?', 1)[0] === href(parseHash(hash).view);

function available(source: Source) {
  if (!validRoute(source.hash) || window.history.length <= 1) return false;
  const api = (window as Window & { navigation?: Travel }).navigation;
  if (!api?.currentEntry) return true;
  const previous = api.entries()[api.currentEntry.index - 1];
  return !!previous?.url && (!source.key || previous.key === source.key) &&
    (new URL(previous.url).hash || href('overview')) === source.hash;
}

export function returnToSource(entry: SourceEntry) {
  const current: SourceEntry | undefined = window.history.state?.repograph;
  if (!entry.source || entry.hash !== window.location.hash || current?.project !== entry.project ||
      current.hash !== entry.hash || current.source?.hash !== entry.source.hash || !available(entry.source)) return false;
  window.history.back();
  return true;
}

export function plainClick(event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>) {
  return !event.defaultPrevented && !event.button && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

function detail(hash: string) {
  const { params } = parseHash(hash);
  return ['path', 'id', 'quick', 'set', 'selected', 'rev'].some(key => params.has(key));
}

function write(entry: SourceEntry) {
  try { window.history.replaceState({ ...window.history.state, repograph: entry }, '', entry.hash || undefined); } catch {}
}

export function watchHistory(project: string, publish: (entry: SourceEntry) => void) {
  const api = (window as Window & { navigation?: Travel }).navigation;
  let current: SourceEntry;
  let key: string | undefined;
  let length = window.history.length;
  let action: string | undefined;
  let link: { hash: string; sidebar: boolean } | undefined;
  function arrive() {
    const hash = window.location.hash;
    const stored: SourceEntry | undefined = window.history.state?.repograph;
    if (current && current.hash === hash && key === api?.currentEntry?.key && stored?.hash === hash && stored.project === project) return;
    if (stored?.project && stored.project !== project && stored.hash === hash) {
      current = { project, hash: href('overview') };
      write(current);
    } else if (stored && stored.hash === hash && stored.project === project) {
      current = stored.source && !available(stored.source) ? { ...stored, source: undefined } : stored;
    } else {
      let source: Source | undefined;
      if (current && (!stored || stored.project === project && stored.hash === current.hash) && validRoute(hash) && action !== 'traverse') {
        const previous = current.hash || href('overview');
        const clicked = link?.hash === hash;
        const overlay = current.place?.search ? 'search' : current.place?.assistant ? 'assistant' : current.place?.shelf?.text.trim() ? 'shelf' : undefined;
        const crossing = parseHash(previous).view !== parseHash(hash).view;
        if (action === 'replace' || (!action && !clicked && !crossing && length === window.history.length)) {
          source = current.source;
        } else if (!(clicked && link?.sidebar) && (crossing || detail(hash) || overlay)) {
          source = { hash: previous, key, overlay };
        }
        if (source && (source.hash === hash || !available(source))) source = undefined;
      }
      current = { project, hash, source };
      write(current);
    }
    action = undefined;
    link = undefined;
    key = api?.currentEntry?.key;
    length = window.history.length;
    publish(current);
  }
  function navigate(event: Event) {
    const move = event as Event & { hashChange: boolean; navigationType: string };
    if (move.hashChange) action = move.navigationType;
  }
  function click(event: MouseEvent) {
    const anchor = plainClick(event) && event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
    link = anchor && !anchor.target && !anchor.hasAttribute('download') ? { hash: anchor.hash, sidebar: !!anchor.closest('.app-sidebar') } : undefined;
  }
  arrive();
  api?.addEventListener('navigate', navigate);
  window.addEventListener('click', click, true);
  window.addEventListener('popstate', arrive);
  window.addEventListener('hashchange', arrive);
  return {
    save(place: Place) {
      if (window.location.hash !== current.hash) return;
      current = { ...current, place };
      write(current);
    },
    stop() {
      api?.removeEventListener('navigate', navigate);
      window.removeEventListener('click', click, true);
      window.removeEventListener('popstate', arrive);
      window.removeEventListener('hashchange', arrive);
    },
  };
}
