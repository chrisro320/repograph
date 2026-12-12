import { Download } from 'lucide-react';
import { fileUrl } from '../api';
import { t } from '../i18n';
import { copyCommands } from './fileClipboard';
import type { CopyCommand } from './fileClipboard';
import { downloadFile } from './contextMenuSupport';
import type { ContextMenuItem } from './ContextMenu';

export function copyMenuItem({ id, label, icon: Icon, key, select }: CopyCommand): ContextMenuItem {
  return { id, label, icon: <Icon size={16} aria-hidden="true" />, shortcut: key, onSelect: select };
}

export function fileMenu(path: string, mtime?: string): ContextMenuItem[] {
  return [...copyCommands([path]).map(copyMenuItem), {
    id: 'download', label: t.shared.objectActions.downloadOriginal, icon: <Download size={16} aria-hidden="true" />,
    onSelect: () => downloadFile(fileUrl(path, mtime), path.slice(path.lastIndexOf('/') + 1)),
  }];
}
