import { useLayoutEffect, useRef, useState } from 'react';
import type { TaxNode } from '@contract';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Loading } from '../../design/ui';
import { number } from '../../shared/format';
import { CategoryDraft, useCategoryDraft } from './CategoryDraft';
import type { ResolveCategory } from './CategoryDraft';
import { Failure } from '../../shared/ui';
import { initialFolderSetSelection } from './gallerySelection';
import { SetThumb } from '../../shared/SetThumb';

export type FolderSetSeed = {
  path: string;
  selectedPaths: string[];
};

export function CreateSet({ count, folder, nodes, maxLeaf, taxonomyEditable, initialCategory, writable, onClose, onCreate }: {
  count: number;
  folder?: FolderSetSeed | null;
  nodes: TaxNode[];
  maxLeaf: number | null;
  taxonomyEditable: boolean;
  initialCategory: string | null;
  writable: boolean;
  onClose: () => void;
  onCreate: (title: string, resolve: ResolveCategory, paths?: string[], previewRevision?: string) => Promise<void>;
}) {
  const folderRead = useRead('setFolder', folder ? [folder.path] : null);
  const preview = folder && folderRead.resource.state === 'ready' ? folderRead.resource.data : null;
  const [title, setTitle] = useState('');
  const titleEdited = useRef(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const initializedFor = useRef<string | null>(null);
  const category = useCategoryDraft(initialCategory);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  useLayoutEffect(() => {
    if (!folder || !preview) return;
    const valid = new Set(preview.items.map(item => item.path));
    if (initializedFor.current !== folder.path) {
      initializedFor.current = folder.path;
      if (!titleEdited.current && preview.suggested_title) {
        setTitle(preview.suggested_title);
      }
      setPicked(initialFolderSetSelection(preview, folder.selectedPaths));
      return;
    }
    setPicked(current => {
      let changed = false;
      const next = new Set<string>();
      for (const path of current) {
        if (valid.has(path)) next.add(path);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [folder, preview]);

  const selectedPaths = folder
    ? (preview ? preview.items.filter(item => picked.has(item.path)).map(item => item.path) : [])
    : undefined;
  const effectiveCount = folder ? (selectedPaths?.length ?? 0) : count;
  const loadingFolder = !!folder && folderRead.resource.state === 'loading';
  const locked = !writable || working || loadingFolder;
  const close = () => { if (!busy.current) onClose(); };

  function togglePath(path: string) {
    setPicked(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return <Dialog title={folder ? '從同資料夾建立素材組' : '組成一組'} open onClose={close}>
    <form className="plan-form" onSubmit={event => {
      event.preventDefault();
      if (!writable || busy.current || loadingFolder || (folder && !preview) || effectiveCount < 2 || !title.trim()) return;
      busy.current = true;
      setWorking(true);
      setError('');
      void onCreate(title.trim(), category.resolve, selectedPaths, preview?.revision).catch(reason => setError(errorMessage(reason))).finally(() => {
        busy.current = false;
        setWorking(false);
      });
    }}>
      {folder ? (
        folderRead.resource.state === 'error' ? <Failure error={folderRead.resource.error} retry={folderRead.retry} />
          : !preview ? <Loading>讀取資料夾素材…</Loading>
          : <>
            <p className="folder-set-intro">
              {preview.items.length < 2
                ? `資料夾「${preview.folder || '根目錄'}」中未成組的素材不足 2 件，無法建立素材組。`
                : preview.subject_folder
                  ? `資料夾「${preview.folder}」符合同主體資料夾，已預選全部 ${number.format(preview.items.length)} 件未成組素材，可依需要勾選調整。`
                  : `資料夾「${preview.folder || '根目錄'}」可能包含不同物件，請明確勾選要組成一組的素材（至少 2 件）。`}
            </p>
            {preview.items.length >= 2 && <fieldset className="folder-set-members" disabled={locked}>
              <div className="folder-set-head">
                <legend>成員（已選 {number.format(effectiveCount)} / {number.format(preview.items.length)} 件）</legend>
                <span className="folder-set-quick">
                  <button type="button" className="button quiet" disabled={locked || effectiveCount === preview.items.length}
                    onClick={() => setPicked(new Set(preview.items.map(item => item.path)))}>全選</button>
                  <button type="button" className="button quiet" disabled={locked || effectiveCount === 0}
                    onClick={() => setPicked(new Set())}>清除</button>
                </span>
              </div>
              <div className="folder-set-list">
                {preview.items.map(item => {
                  const checked = picked.has(item.path);
                  return <label key={item.path} className="folder-set-row" title={item.path}>
                    <input type="checkbox" checked={checked} onChange={() => togglePath(item.path)} />
                    <SetThumb item={item} kind={item.kind} />
                    <span className="folder-set-name">{item.name}</span>
                  </label>;
                })}
              </div>
            </fieldset>}
          </>
      ) : (
        <p>將 {number.format(count)} 件素材組在一起。已屬於其他組的素材會移入新組，不會搬動原始檔案。</p>
      )}
      <label className="gallery-field">組名<input required value={title} onChange={event => { titleEdited.current = true; setTitle(event.target.value); }} disabled={locked} /></label>
      <CategoryDraft label="素材組類別" nodes={nodes} maxLeaf={maxLeaf} draft={category} disabled={locked} editable={taxonomyEditable} />
      {error && <p className="review-warning" role="alert">{error}</p>}
      <div className="plan-actions"><Button disabled={working} onClick={close}>取消</Button>
        <Button type="submit" className="primary" disabled={locked || effectiveCount < 2 || !title.trim()}>{working ? '建立中…' : '建立素材組'}</Button></div>
    </form>
  </Dialog>;
}
