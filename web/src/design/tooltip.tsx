import { useEffect, useId } from 'react';
import './tooltip.css';

const keyHint = /\s*[（(](?:(?:快捷鍵|快捷键|shortcut)\s*)?((?:(?:Ctrl|Control|Alt|Shift|Meta)\s*\+\s*|⌘)*(?:[A-Z0-9↑↓←→＋−/?]|Enter|Space|Esc(?:ape)?|Tab|Delete|Backspace|Home|End|F\d{1,2}))[）)]$/i;

function describe(tip: HTMLElement, anchor: HTMLElement, title: string) {
  const hint = keyHint.exec(title);
  tip.textContent = hint ? title.slice(0, hint.index) : title;
  const keys = hint?.[1] ?? anchor.getAttribute('aria-keyshortcuts');
  if (keys) {
    const cap = document.createElement('kbd');
    cap.textContent = keys.replace(/Control/g, 'Ctrl');
    tip.append(' ', cap);
  }
}

function visibleText(anchor: HTMLElement) {
  const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width > 1 && box.height > 1) text += node.textContent;
  }
  return text.replace(/\s+/g, ' ').trim();
}

function redundant(anchor: HTMLElement, title: string) {
  return visibleText(anchor) === title.trim()
    && ![anchor, ...anchor.querySelectorAll('*')].some(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
}

const restDelay = 500, graceDelay = 80, warmWindow = 300;

function revealsTruncated(anchor: HTMLElement, title: string) {
  const text = anchor.textContent?.trim() ?? '';
  return !!text && title.trim().endsWith(text) && anchor.scrollWidth > anchor.clientWidth + 1;
}

function lane(anchor: HTMLElement, rect: DOMRect) {
  for (let element = anchor.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    const box = element.getBoundingClientRect();
    return { left: Math.min(rect.left, box.left), right: Math.max(rect.right, box.right) };
  }
  return rect;
}

function place(tip: HTMLElement, anchor: HTMLElement, title: string, pointer: PointerEvent | null) {
  const rect = anchor.getBoundingClientRect();
  const gap = 8, width = tip.offsetWidth, height = tip.offsetHeight;
  const maxX = document.documentElement.clientWidth - gap - width, maxY = window.innerHeight - gap - height;
  const sideways = rect.width >= 120 && rect.width >= 5 * rect.height;
  const side = sideways ? lane(anchor, rect) : rect;
  const fit = (left: number, right: number, top: number, bottom: number, outer = { left, right }): [number, number] | undefined => {
    const x = (left + right - width) / 2, y = (top + bottom - height) / 2;
    const vertical: [boolean, number, number][] = [[top - gap - height >= gap, x, top - gap - height], [bottom + gap <= maxY, x, bottom + gap]];
    const horizontal: [boolean, number, number][] = [[outer.right + gap <= maxX, outer.right + gap, y], [outer.left - gap - width >= gap, outer.left - gap - width, y]];
    const spot = (sideways ? [...horizontal, ...vertical] : [...vertical, ...horizontal]).find(([fits]) => fits);
    return spot && [spot[1], spot[2]];
  };
  const inset = parseFloat(getComputedStyle(tip).paddingInlineStart) + tip.clientLeft;
  const px = pointer?.clientX ?? (rect.left + rect.right) / 2, py = pointer?.clientY ?? (rect.top + rect.bottom) / 2;
  const [x, y] = revealsTruncated(anchor, title)
    ? [rect.left + parseFloat(getComputedStyle(anchor).paddingInlineStart) - inset, (rect.top + rect.bottom - height) / 2]
    : fit(rect.left, rect.right, rect.top, rect.bottom, side) ?? fit(px, px, py, py) ?? [gap, gap];
  const snap = (value: number, max: number) => `${Math.round(Math.max(gap, Math.min(value, max)) * devicePixelRatio) / devicePixelRatio}px`;
  tip.style.left = snap(x, maxX);
  tip.style.top = snap(y, maxY);
}

export function AnchorTooltip() {
  const id = useId();
  useEffect(() => {
    const tip = document.createElement('div');
    tip.id = id;
    tip.className = 'anchor-tooltip';
    tip.popover = 'manual';
    tip.setAttribute('role', 'tooltip');
    let anchor: HTMLElement | null = null, pending: HTMLElement | null = null, timer = 0, warmUntil = 0;
    let title = '', previousDescription: string | null = null, pointer: PointerEvent | null = null;
    let fallbackName: string | null = null, quiet = false;
    const observer = new MutationObserver(changed);
    const sizes = new ResizeObserver(() => {
      if (!anchor) return;
      if (!anchor.getClientRects().length) hide();
      else if (!quiet) place(tip, anchor, title, pointer);
    });
    const watch = () => {
      if (!anchor) return;
      observer.observe(anchor, { attributes: true, attributeFilter: ['title', 'aria-keyshortcuts', 'aria-describedby'] });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    function linkDescription() {
      if (!anchor) return;
      anchor.setAttribute('aria-describedby', previousDescription ? `${previousDescription} ${id}` : id);
      const description = !previousDescription && anchor.getAttribute('aria-description');
      tip.setAttribute('aria-label', description ? `${description}。${title}` : title);
    }
    function changed(records: MutationRecord[]) {
      if (!anchor) return;
      if (!records.some(record => record.type === 'attributes')) {
        if (!anchor.isConnected) hide();
        return;
      }
      observer.disconnect();
      if (records.some(record => record.attributeName === 'aria-describedby')) previousDescription = anchor.getAttribute('aria-describedby');
      if (records.some(record => record.attributeName === 'title')) {
        title = anchor.title;
        if (!title || !anchor.isConnected) { hide(); return; }
        anchor.title = '';
        if (fallbackName !== null && anchor.getAttribute('aria-label') === fallbackName) {
          fallbackName = title;
          anchor.setAttribute('aria-label', title);
        }
      }
      quiet = redundant(anchor, title);
      if (!quiet) {
        describe(tip, anchor, title);
        linkDescription();
        place(tip, anchor, title, pointer);
      }
      watch();
    }
    function release() {
      clearTimeout(timer);
      pending = null;
      if (!anchor) return;
      const records = observer.takeRecords();
      observer.disconnect();
      sizes.disconnect();
      if (title && !records.some(record => record.attributeName === 'title')) anchor.title = title;
      if (!records.some(record => record.attributeName === 'aria-describedby')) {
        if (previousDescription === null) anchor.removeAttribute('aria-describedby');
        else anchor.setAttribute('aria-describedby', previousDescription);
      }
      if (fallbackName !== null && anchor.getAttribute('aria-label') === fallbackName) anchor.removeAttribute('aria-label');
      anchor = null;
      warmUntil = performance.now() + warmWindow;
    }
    function hide() {
      release();
      pointer = null;
      if (tip.matches(':popover-open')) tip.hidePopover();
    }
    function show(next: HTMLElement) {
      release();
      if (!next.isConnected || !next.title || !next.getClientRects().length) { hide(); return; }
      anchor = next;
      title = next.title;
      previousDescription = next.getAttribute('aria-describedby');
      fallbackName = next.matches('a[href],button,[role="button"]') && !next.hasAttribute('aria-label') && !next.hasAttribute('aria-labelledby')
        && !next.textContent?.trim() && !next.querySelector('[alt]:not([alt=""]), [aria-label]') ? title : null;
      if (fallbackName !== null) next.setAttribute('aria-label', fallbackName);
      next.title = '';
      quiet = redundant(next, title);
      watch();
      sizes.observe(next);
      if (quiet) {
        timer = window.setTimeout(() => { if (anchor === next && tip.matches(':popover-open')) tip.hidePopover(); }, graceDelay);
        return;
      }
      describe(tip, next, title);
      linkDescription();
      const host = next.closest('dialog[open], :popover-open') ?? document.body;
      const moving = tip.parentElement === host && tip.checkVisibility();
      if (tip.parentElement !== host) host.append(tip);
      tip.toggleAttribute('data-moving', moving);
      if (!tip.matches(':popover-open')) tip.showPopover();
      place(tip, next, title, pointer);
      sizes.observe(tip);
    }
    const titled = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[title]') : null;
    function aim(next: HTMLElement | null, immediate: boolean) {
      if (next && next === anchor) { if (!quiet) clearTimeout(timer); return; }
      if (next && next === pending && !immediate) return;
      if (!next?.title) { hide(); return; }
      if (immediate || anchor || performance.now() < warmUntil) show(next);
      else {
        clearTimeout(timer);
        pending = next;
        timer = window.setTimeout(() => show(next), restDelay);
      }
    }
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    window.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      const next = titled(event.target);
      if (next && (next === anchor || next.title && next !== titled(event.relatedTarget))) {
        pointer = event;
        aim(next, false);
      }
    }, options);
    window.addEventListener('pointerout', event => {
      const previous = anchor ?? pending;
      if (event.pointerType === 'touch' || !previous || titled(event.target) !== previous) return;
      const next = titled(event.relatedTarget);
      if (next === previous || next?.title) return;
      if (anchor && event.relatedTarget) {
        clearTimeout(timer);
        timer = window.setTimeout(hide, graceDelay);
      } else hide();
    }, options);
    window.addEventListener('focusin', event => {
      pointer = null;
      aim(event.target instanceof Element && event.target.matches(':focus-visible') ? titled(event.target) : null, true);
    }, options);
    window.addEventListener('focusout', hide, options);
    window.addEventListener('pointerdown', hide, options);
    window.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, options);
    window.addEventListener('wheel', hide, { ...options, passive: true });
    window.addEventListener('scroll', hide, options);
    window.addEventListener('resize', hide, options);
    window.addEventListener('blur', hide, { signal: events.signal });
    return () => { events.abort(); hide(); tip.remove(); };
  }, [id]);
  return null;
}
