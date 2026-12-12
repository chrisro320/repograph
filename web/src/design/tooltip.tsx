import { useEffect, useId } from 'react';
import { pointerTooltip } from './tooltipGeometry';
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

function redundant(anchor: HTMLElement, title: string) {
  if (anchor.hasAttribute('aria-keyshortcuts')) return false;
  const label = title.replace(/\s+/g, ' ').trim();
  const clipped = (el: Element) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    const part = node.textContent ?? '';
    if (part.trim() === label && node.parentElement && !clipped(node.parentElement) && !clipped(anchor)) return true;
    text += part;
  }
  return text.replace(/\s+/g, ' ').trim() === label && ![anchor, ...anchor.querySelectorAll('*')].some(clipped);
}

const restDelay = 500, restRadius = 5, fadeDelay = 140;

function place(tip: HTMLElement, anchor: HTMLElement, pointer: { x: number; y: number } | null) {
  tip.toggleAttribute('data-pointer', !!pointer);
  if (pointer) {
    const width = tip.offsetWidth;
    const height = Math.max(tip.offsetHeight, tip.scrollHeight + tip.offsetHeight - tip.clientHeight);
    const frame = pointerTooltip(pointer, { width, height }, {
      width: document.documentElement.clientWidth, height: document.documentElement.clientHeight,
    });
    tip.style.visibility = frame.maxHeight < 12 ? 'hidden' : '';
    tip.style.maxBlockSize = `${frame.maxHeight}px`;
    tip.style.left = `${frame.x}px`;
    tip.style.top = `${frame.y}px`;
    return;
  }
  tip.style.removeProperty('max-block-size');
  tip.style.removeProperty('visibility');
  const rect = anchor.getBoundingClientRect();
  const gap = 8, width = tip.offsetWidth, height = tip.offsetHeight;
  const maxX = document.documentElement.clientWidth - gap - width, maxY = window.innerHeight - gap - height;
  const x = (rect.left + rect.right - width) / 2;
  const above = rect.top - gap - height, below = rect.bottom + gap;
  const y = above >= gap || (below > maxY && rect.top > window.innerHeight - rect.bottom) ? above : below;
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
    let anchor: HTMLElement | null = null, timer = 0, fadeTimer = 0;
    let title = '', previousDescription: string | null = null;
    let fallbackName: string | null = null;
    let pointer: { x: number; y: number } | null = null;
    const observer = new MutationObserver(changed);
    const sizes = new ResizeObserver(() => {
      if (!anchor) return;
      if (!anchor.getClientRects().length) hide();
      else if (tip.matches(':popover-open') && !tip.hasAttribute('data-leaving')) place(tip, anchor, pointer);
    });
    const watch = () => {
      if (!anchor) return;
      observer.observe(anchor, { attributes: true, attributeFilter: ['title', 'aria-keyshortcuts', 'aria-describedby'] });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    const descriptionIds = () => previousDescription ? `${previousDescription} ${id}` : id;
    function unlinkDescription() {
      if (!anchor || anchor.getAttribute('aria-describedby') !== descriptionIds()) return;
      if (previousDescription === null) anchor.removeAttribute('aria-describedby');
      else anchor.setAttribute('aria-describedby', previousDescription);
    }
    function linkDescription() {
      if (!anchor) return;
      anchor.setAttribute('aria-describedby', descriptionIds());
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
      if (tip.matches(':popover-open') && !tip.hasAttribute('data-leaving')) {
        if (redundant(anchor, title)) { hide(); return; }
        describe(tip, anchor, title);
        linkDescription();
        place(tip, anchor, pointer);
      }
      watch();
    }
    function dismiss() {
      window.clearTimeout(timer);
      window.clearTimeout(fadeTimer);
      sizes.disconnect();
      unlinkDescription();
      if (tip.matches(':popover-open')) tip.hidePopover();
      tip.removeAttribute('data-leaving');
    }
    function fade() {
      sizes.disconnect();
      if (!tip.matches(':popover-open') || tip.hasAttribute('data-leaving')) return;
      unlinkDescription();
      tip.setAttribute('data-leaving', '');
      fadeTimer = window.setTimeout(() => {
        if (tip.matches(':popover-open')) tip.hidePopover();
        tip.removeAttribute('data-leaving');
      }, fadeDelay);
    }
    function release() {
      window.clearTimeout(timer);
      pointer = null;
      if (!anchor) return;
      const records = observer.takeRecords();
      observer.disconnect();
      if (title && !records.some(record => record.attributeName === 'title')) anchor.title = title;
      if (fallbackName !== null && anchor.getAttribute('aria-label') === fallbackName) anchor.removeAttribute('aria-label');
      anchor = null;
    }
    function hide() {
      dismiss();
      release();
    }
    function dismissInteraction() {
      if (anchor && pointer) dismiss();
      else hide();
    }
    function bind(next: HTMLElement) {
      if (next === anchor) return;
      fade();
      release();
      if (!next.title || !next.isConnected) return;
      anchor = next;
      title = next.title;
      previousDescription = next.getAttribute('aria-describedby');
      fallbackName = next.matches('a[href],button,[role="button"]') && !next.hasAttribute('aria-label') && !next.hasAttribute('aria-labelledby')
        && !next.textContent?.trim() && !next.querySelector('[alt]:not([alt=""]), [aria-label]') ? title : null;
      if (fallbackName !== null) next.setAttribute('aria-label', fallbackName);
      next.title = '';
      watch();
    }
    function show() {
      if (tip.hasAttribute('data-leaving')) dismiss();
      const next = anchor;
      if (!next?.isConnected || !next.getClientRects().length) { hide(); return; }
      if (redundant(next, title)) return;
      observer.disconnect();
      describe(tip, next, title);
      linkDescription();
      watch();
      sizes.observe(next);
      const host = next.closest('dialog[open], :popover-open') ?? document.body;
      if (tip.parentElement !== host) host.append(tip);
      if (!tip.matches(':popover-open')) tip.showPopover();
      place(tip, next, pointer);
      sizes.observe(tip);
    }
    const titled = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[title]') : null;
    function rest(event: PointerEvent) {
      if (!anchor || event.pointerType === 'touch' || event.buttons) return;
      if (pointer && (event.clientX - pointer.x) ** 2 + (event.clientY - pointer.y) ** 2 <= restRadius ** 2) return;
      fade();
      pointer = { x: event.clientX, y: event.clientY };
      window.clearTimeout(timer);
      timer = window.setTimeout(show, restDelay);
    }
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    window.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      const next = titled(event.target);
      if (!next || next === anchor || !next.title) return;
      bind(next);
      rest(event);
    }, options);
    window.addEventListener('pointermove', event => {
      if (!anchor || !pointer || event.pointerType === 'touch' || event.buttons) return;
      const next = titled(event.target);
      if (next !== anchor) {
        fade();
        release();
        if (!next?.title) return;
        bind(next);
      }
      rest(event);
    }, { ...options, passive: true });
    window.addEventListener('pointerout', event => {
      if (event.pointerType !== 'touch' && pointer && anchor && titled(event.relatedTarget) !== anchor) {
        fade();
        release();
      }
    }, options);
    window.addEventListener('focusin', event => {
      const next = event.target instanceof Element && event.target.matches(':focus-visible') ? titled(event.target) : null;
      if (!next) { dismissInteraction(); return; }
      bind(next);
      window.clearTimeout(timer);
      pointer = null;
      show();
    }, options);
    window.addEventListener('focusout', dismissInteraction, options);
    window.addEventListener('pointerdown', dismissInteraction, options);
    window.addEventListener('keydown', event => { if (event.key === 'Escape') dismissInteraction(); }, options);
    window.addEventListener('wheel', dismissInteraction, { ...options, passive: true });
    window.addEventListener('scroll', dismissInteraction, options);
    window.addEventListener('resize', dismissInteraction, options);
    window.addEventListener('blur', hide, { signal: events.signal });
    return () => { events.abort(); hide(); tip.remove(); };
  }, [id]);
  return null;
}
