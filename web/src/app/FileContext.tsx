import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Check, CircleAlert, FolderTree } from 'lucide-react';
import { useRead } from '../api/hooks';
import { usePresenceMotion } from '../design/motion';
import { t } from '../i18n';
import { href } from '../routes';
import { ContextMenu } from '../shared/ContextMenu';
import type { ContextMenuItem } from '../shared/ContextMenu';
import { shouldUseNativeContextMenu } from '../shared/contextMenuSupport';
import { commitCommand, copyCommands, copyFiles, copySetFiles, isCopyShortcut, onCopyResult } from '../shared/fileClipboard';
import type { CopyResult } from '../shared/fileClipboard';
import { copyMenuItem, fileMenu } from '../shared/fileMenu';
import { fileTarget } from '../shared/fileTarget';

type Location = NonNullable<ReturnType<typeof fileTarget>> & { x: number; y: number; restore: HTMLElement; host: HTMLElement };

function FileMenu({ location, close }: { location: Location; close: () => void }) {
  const { target, element, x, y, restore, host } = location;
  const { value } = target;
  const parent = value.slice(0, Math.max(0, value.lastIndexOf('/')));
  const tree = useRead('tree', target.kind === 'tree' ? [parent, true] : null).resource;
  const group = useRead('set', target.kind === 'set' ? [value] : null).resource;
  const node = tree.state === 'ready' ? tree.data.children.find(child => child.path === value) : null;
  const kind = target.kind === 'tree' ? node?.type === 'dir' ? 'folder' : node?.type ?? 'path' : target.kind;
  const items: ContextMenuItem[] = [];
  const link = element.getAttribute('href');
  const focus = () => { if (restore.isConnected) restore.focus({ preventScroll: true }); };
  if ((link?.startsWith('#/') && link !== window.location.hash) || element.dataset.fileOpen === 'true') {
    items.push({ id: 'open', label: t.common.open, icon: <ArrowUpRight size={16} aria-hidden="true" />, onSelect: () => {
      if (element.isConnected && element.getAttribute('href') === link) element.click();
      else if (link) window.location.hash = link;
    } });
  }
  if (kind === 'commit') items.push(copyMenuItem(commitCommand(value)));
  else if (kind === 'set') {
    if (group.state === 'ready' && group.data.id === value && group.data.items.length) {
      const set = group.data;
      items.push(...copyCommands(set.items.map(item => item.path), !set.missing.length).map(copyMenuItem));
    } else items.push({ id: 'unavailable', label: group.state === 'loading' ? t.shared.objectActions.waitForOperation : t.shared.objectActions.setAssetsUnavailable,
      disabled: true, onSelect: focus });
  } else {
    if (kind === 'folder' && !link) {
      const to = href('tree', { path: value, tab: 'impact' });
      if (to !== window.location.hash) items.push({ id: 'impact', label: t.tree.impact, icon: <FolderTree size={16} aria-hidden="true" />, onSelect: () => { window.location.hash = to; } });
    }
    items.push(...kind === 'file' ? fileMenu(value) : copyCommands([value], false).map(copyMenuItem));
  }
  return createPortal(<ContextMenu label={value} x={x} y={y} testId={kind} items={items} restoreOnSelect
    onClose={restoreFocus => { close(); if (restoreFocus) focus(); }} />, host);
}

function CopyReceipt({ result }: { result: CopyResult }) {
  const presence = usePresenceMotion<HTMLDivElement>();
  const Icon = result.ok ? Check : CircleAlert;
  const host = Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body;
  return createPortal(<div className={`workspace-notice copy-receipt${result.ok ? '' : ' is-error'}`} ref={presence} role={result.ok ? 'status' : 'alert'}>
    <Icon size={16} aria-hidden="true" /><span>{result.message}</span>
  </div>, host);
}

export function FileContext({ route }: { route: string }) {
  const [location, setLocation] = useState<Location | null>(null);
  const [result, setResult] = useState<CopyResult | null>(null);
  useLayoutEffect(() => { setLocation(null); setResult(null); }, [route]);
  useEffect(() => onCopyResult(setResult), []);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), result.ok ? 2400 : 7000);
    return () => window.clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    function open(event: MouseEvent | KeyboardEvent) {
      if (event.defaultPrevented || shouldUseNativeContextMenu(event.target)) return;
      const hit = fileTarget(event.target);
      if (!hit) return;
      event.preventDefault();
      const rect = hit.element.getBoundingClientRect();
      const mouse = 'clientX' in event && (event.clientX || event.clientY);
      const restore = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : hit.element;
      setLocation({ ...hit, restore, host: hit.element.closest('dialog[open]') ?? document.body,
        x: mouse ? event.clientX : rect.left + Math.min(rect.width / 2, 120), y: mouse ? event.clientY : rect.bottom });
    }
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (!event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return open(event);
      if (!isCopyShortcut(event)) return;
      const hit = fileTarget(event.target);
      if (!hit) return;
      const { kind, value } = hit.target;
      if (kind === 'path' || kind === 'folder' || kind === 'commit') {
        event.preventDefault();
        const command = kind === 'commit' ? commitCommand(value) : copyCommands([value], false)[0];
        command.select();
      } else if (window.repographDesktop?.copyFiles && (kind === 'file' || kind === 'set')) {
        event.preventDefault();
        if (kind === 'set') void copySetFiles(value); else void copyFiles([value]);
      }
    }
    document.addEventListener('contextmenu', open);
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('contextmenu', open);
      document.removeEventListener('keydown', keydown);
    };
  }, []);
  return <>{location && <FileMenu location={location} close={() => setLocation(null)} />}{result && <CopyReceipt result={result} />}</>;
}
