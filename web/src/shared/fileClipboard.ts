import { Copy, Files, Link2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { currentMeta, loadRead } from '../api';
import { t } from '../i18n';
import { copyText, shouldUseNativeContextMenu } from './contextMenuSupport';
import { shortcutLabel } from './shortcuts';

export interface CopyResult { message: string; ok: boolean }
export interface CopyCommand { id: string; label: string; icon: LucideIcon; key?: string; select: () => void }

const labels = t.shared.contextMenu;
const pathsLabel = t.shared.objectActions;
const listeners = new Set<(result: CopyResult) => void>();

export function onCopyResult(listener: (result: CopyResult) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function report(ok: boolean, message: string) {
  for (const listener of listeners) listener({ ok, message });
}

export function isCopyShortcut(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.isComposing && !event.repeat &&
    (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c' &&
    !shouldUseNativeContextMenu(event.target) && !document.querySelector('[role="menu"]:popover-open');
}

export function isFileCopyShortcut(event: KeyboardEvent) {
  return !!window.repographDesktop?.copyFiles && isCopyShortcut(event);
}

export async function copyFiles(paths: readonly string[]) {
  let ok = false;
  try {
    if (paths.length && window.repographDesktop?.copyFiles) ok = await window.repographDesktop.copyFiles([...paths]);
  } catch {
    ok = false;
  }
  report(ok, ok ? labels.filesCopied(paths.length) : labels.copyFilesFailed);
}

export async function copySetFiles(id: string) {
  const project = currentMeta()?.repo_root;
  try {
    const set = await loadRead('set', [id]);
    if (set.id !== id || currentMeta()?.repo_root !== project) return report(false, labels.copyFilesFailed);
    if (set.missing.length) return report(false, labels.setIncomplete);
    await copyFiles(set.items.map(item => item.path));
  } catch {
    report(false, labels.copyFilesFailed);
  }
}

export function commitCommand(id: string): CopyCommand {
  return { id: 'copy-commit', label: labels.copyCommit, icon: Copy, key: shortcutLabel('C'), select: async () => {
    const ok = await copyText(id);
    report(ok, ok ? labels.commitCopied : labels.copyFailed);
  } };
}

export function copyCommands(paths: readonly string[], files = true): CopyCommand[] {
  if (!paths.length) return [];
  const commands: CopyCommand[] = [];
  if (files && window.repographDesktop?.copyFiles) commands.push({
    id: 'copy-file', label: labels.copyFiles(paths.length), icon: Files, key: shortcutLabel('C'), select: () => void copyFiles(paths),
  });
  commands.push({
    id: 'copy-path', label: paths.length === 1 ? pathsLabel.copyRelativePath : labels.copyPaths(paths.length), icon: Link2,
    key: files ? undefined : shortcutLabel('C'),
    select: async () => {
      const ok = await copyText(paths.join('\n'));
      report(ok, ok ? paths.length === 1 ? pathsLabel.copiedRelativePath(paths[0]) : labels.pathsCopied(paths.length) : pathsLabel.copyPathFailed);
    },
  });
  return commands;
}
