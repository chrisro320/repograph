import type { KeyboardEvent } from 'react';

export function folderKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
  const link = event.target;
  if (!(link instanceof HTMLAnchorElement)) return;
  if (event.key === ' ') {
    event.preventDefault();
    if (!event.repeat) link.click();
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  const links = [...event.currentTarget.querySelectorAll('a')];
  const index = links.indexOf(link);
  const columns = links.findIndex(item => item.offsetTop !== links[0].offsetTop);
  const stride = columns < 0 ? links.length : columns;
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - stride, ArrowDown: index + stride,
    Home: 0, End: links.length - 1 }[event.key];
  if (next !== undefined && links[next]) {
    event.preventDefault();
    links[next].focus();
  }
}
