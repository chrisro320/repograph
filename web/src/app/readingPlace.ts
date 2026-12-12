import { plainClick } from '../shared/sourceHistory';
import type { Place } from '../shared/sourceHistory';

const panes = ['.panel', '.panel-content', '.atlas-directory-scroll', '.doc-switch nav', '.gallery-scroller', '.bench-info', '.bench-rail',
  '.inbox-list', '.inbox-doc-body', '.module-canvas', '.file-outline ol', '.code-preview', '.markdown-table-scroll', '.markdown-mermaid-scroll'];

export function readPlace(root: HTMLElement, target: Element | null): Place {
  const place: Place = { top: window.scrollY, left: window.scrollX, panes: [], open: [] };
  for (const selector of panes) {
    root.querySelectorAll<HTMLElement>(selector).forEach((pane, index) => {
      if (pane.scrollTop || pane.scrollLeft || !index) place.panes.push([selector, index, pane.scrollTop, pane.scrollLeft]);
    });
  }
  root.querySelectorAll('details').forEach((item, i) => { if (item.open) place.open.push(i); });
  const anchor = target?.closest<HTMLAnchorElement>('a[href^="#/"]');
  const search = anchor?.closest('dialog')?.querySelector<HTMLInputElement>('.project-search-input input');
  if (search && anchor) {
    const dialog = search.closest('dialog')!;
    const list = dialog.querySelector<HTMLElement>('.project-search-results')!;
    place.search = { text: search.value, active: [...list.querySelectorAll('[role="option"]')].indexOf(anchor),
      settled: !!dialog.querySelector<HTMLInputElement>('.search-settled input')?.checked, top: list.scrollTop };
  } else if (anchor) {
    const drawer = anchor.closest('#assistant-drawer');
    if (drawer) {
      place.assistant = true;
      const log = drawer.querySelector('.assistant-log');
      if (log) place.panes.push(['.assistant-log', 0, log.scrollTop, log.scrollLeft]);
    }
    const href = anchor.getAttribute('href')!;
    const index = [...(drawer ?? root).querySelectorAll(`a[href="${CSS.escape(href)}"]`)].indexOf(anchor);
    if (index >= 0) place.focus = { href, index };
  }
  place.tab = root.querySelector<HTMLElement>('[data-source-tab]')?.dataset.sourceTab;
  root.querySelectorAll('.ref-list').forEach(list => {
    const key = list.closest<HTMLElement>('[data-reference]')?.dataset.reference ?? 'primary';
    (place.refs ??= {})[key] = list.children.length;
  });
  const field = root.querySelector<HTMLInputElement>('.doc-search input');
  if (field) place.shelf = { text: field.value, settled: !!root.querySelector<HTMLInputElement>('.doc-only-settled input')?.checked, focused: target === field };
  return place;
}

export function trackPlace(root: HTMLElement, hash: string, place: Place | undefined, save: (place: Place) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let restoring = !!place;
  let timeout = 0;
  let frame = 0;
  let changes: MutationObserver | undefined;
  let size: ResizeObserver | undefined;
  function finish() {
    restoring = false;
    changes?.disconnect();
    size?.disconnect();
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timeout);
  }
  function restore() {
    if (!place || !restoring || window.location.hash !== hash || root.querySelector('[data-return-pending]')) return;
    const drawer = document.querySelector<HTMLElement>('#assistant-drawer');
    const details = root.querySelectorAll('details');
    for (const i of place.open) if (details[i] && !details[i].open) details[i].open = true;
    let ready = true;
    for (const [selector, index, top, left] of place.panes) {
      const pane = selector === '.assistant-log' ? drawer?.querySelector(selector) : panes.includes(selector) && root.querySelectorAll(selector)[index];
      if (!pane) { ready = false; continue; }
      if (pane.scrollTop !== top) pane.scrollTop = top;
      if (pane.scrollLeft !== left) pane.scrollLeft = left;
      if (Math.abs(pane.scrollTop - top) > 1 || Math.abs(pane.scrollLeft - left) > 1) ready = false;
    }
    if (window.scrollY !== place.top || window.scrollX !== place.left) window.scrollTo(place.left, place.top);
    if (Math.abs(window.scrollY - place.top) > 1) ready = false;
    if (place.shelf?.focused) {
      const field = root.querySelector<HTMLInputElement>('.doc-search input');
      if (field) field.focus({ preventScroll: true }); else ready = false;
    }
    if (place.focus) {
      const scope = place.assistant ? drawer : root;
      const item = scope?.querySelectorAll<HTMLElement>(`a[href="${CSS.escape(place.focus.href)}"]`)[place.focus.index];
      if (item && !item.closest('[inert], [data-waiting-modal]')) {
        for (let parent = item.closest('details'); parent; parent = parent.parentElement?.closest('details') ?? null) {
          if (!parent.open) parent.open = true;
        }
        const focus = item.closest<HTMLElement>('[role="treeitem"]') ?? item;
        if (document.activeElement !== focus) focus.focus({ preventScroll: true });
        ready &&= document.activeElement === focus;
      } else ready = false;
    }
    if (ready) finish();
  }
  if (place) {
    const retry = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(restore);
    };
    changes = new MutationObserver(retry);
    changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-return-pending', 'open'] });
    const drawer = place.assistant && document.getElementById('assistant-drawer');
    if (drawer) changes.observe(drawer, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'data-waiting-modal'] });
    size = new ResizeObserver(retry);
    size.observe(document.getElementById('main-content') ?? root);
    retry();
    timeout = window.setTimeout(finish, 5000);
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, finish, { capture: true, passive: true, signal, once: true });
  }
  let idle = 0;
  function record(target: Element | null = document.activeElement) {
    window.clearTimeout(idle);
    if (!restoring && window.location.hash === hash) save(readPlace(root, target));
  }
  window.addEventListener('click', event => {
    if (!plainClick(event) || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>('a[href^="#/"]');
    if (link && (link.target || link.hasAttribute('download'))) return;
    if (link || event.target.closest('.window-history')) record(link);
  }, { signal, capture: true });
  window.addEventListener('submit', event => {
    if (event.target instanceof Element && event.target.matches('.doc-search')) record();
  }, { signal, capture: true });
  window.addEventListener('keydown', event => { if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) record(); }, { signal });
  function scrolled(event: Event) {
    if (restoring || (event.target !== document && !(event.target instanceof Element && root.contains(event.target)))) return;
    window.clearTimeout(idle);
    if (event.type === 'scrollend') record();
    else idle = window.setTimeout(record, 150);
  }
  window.addEventListener('scroll', scrolled, { signal, capture: true, passive: true });
  window.addEventListener('scrollend', scrolled, { signal, capture: true, passive: true });
  return () => {
    controller.abort();
    window.clearTimeout(idle);
    finish();
  };
}
