import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { FilePlus2, LoaderCircle } from 'lucide-react';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { t } from '../../i18n';
import type { ManageNotice } from '../../shared/manageNotice';
import type { CategoryIndex } from '../../shared/taxonomy';
import { assetFolderParams, categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import { gallerySelectionClear, navigateFilters } from './galleryRoutes';

export function useGalleryImport({ category, categories, revision, blocked, onNotice, onImported }: {
  category: string | null; categories: CategoryIndex; revision: string | undefined; blocked: string | null;
  onNotice: (notice: ManageNotice) => void; onImported: (path: string) => void;
}) {
  const [destination, setDestination] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const uploading = useRef(false);
  function target(event: DragEvent) {
    const node = event.target instanceof Element ? event.target : null;
    const folder = node?.closest<HTMLElement>('[data-folder-id], [data-folder-select], [data-category-id]');
    const id = folder?.dataset.folderId ?? folder?.dataset.folderSelect ?? folder?.dataset.categoryId ?? category;
    return id && (id === UNCATEGORIZED || categories.has(id)) ? id : null;
  }
  function label(id: string | null) {
    return id === null ? t.assets.taxonomy.allAssets : categoryPath(categories, id);
  }
  function dragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const canImport = !!api.importAssets && !blocked && !!revision && !uploading.current;
    event.dataTransfer.dropEffect = canImport ? 'copy' : 'none';
    setDestination(canImport ? label(target(event)) : null);
  }
  function dragLeave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDestination(null);
  }
  async function drop(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDestination(null);
    if (uploading.current) return;
    const files = Array.from(event.dataTransfer.files);
    if (blocked || !api.importAssets || !revision || !files.length || files.length > 512 || files.some(file => !file.size) || files.reduce((sum, file) => sum + file.size, 0) >= 2 ** 31) {
      onNotice({ message: blocked || (!api.importAssets ? t.errors.unsupported : !revision ? t.errors.scanning : t.assets.gallery.invalidImport), undoable: false, tone: 'error' });
      return;
    }
    const dest = target(event);
    const snapshot = window.location.hash;
    uploading.current = true;
    setPending(files.length);
    try {
      const { item } = await api.importAssets({ files, category: dest === UNCATEGORIZED ? null : dest }, revision);
      if (window.location.hash === snapshot) {
        navigateFilters({ ...gallerySelectionClear, ...assetFolderParams(dest), sort: null, q: null, kind: null, zone: null, status: null,
          tag: null, ref: null, view: null, orphan: null, suggested: null, suggestion: null, cleanup: null }, false, snapshot);
        onImported(item.paths.at(-1)!);
      }
      onNotice({ message: t.assets.gallery.imported(item.paths.length, label(dest)), undoable: true });
    } catch (error) {
      onNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    } finally {
      uploading.current = false;
      setPending(0);
    }
  }
  return {
    handlers: { onDragEnter: dragOver, onDragOver: dragOver, onDragLeave: dragLeave, onDrop: drop },
    feedback: pending || destination ? <div className="gallery-import" role="status"><span>{pending
      ? <><LoaderCircle size={16} className="spinning" aria-hidden="true" />{t.assets.gallery.importing(pending)}</>
      : <><FilePlus2 size={16} aria-hidden="true" />{t.assets.gallery.importInto(destination!)}</>}</span></div> : null,
  };
}
