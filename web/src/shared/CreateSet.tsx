import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { TaxNode } from '@contract';
import { errorMessage, useRead } from '../api/hooks';
import { Button, Dialog, Skeleton } from '../design/ui';
import { number } from './format';
import { CategoryDraft } from './CategoryDraft';
import { Failure } from './ui';
import { initialFolderSetSelection } from './assetSets';
import { SetThumb } from './SetThumb';

type FolderSetSeed = {
  path: string;
  selectedPaths: string[];
};

export function CreateSet({ count, folder, nodes, maxLeaf, initialName, initialCategory, blocked, pending, operationError, onClose, onCreate, onCreateCategory }: {
  count: number;
  folder?: FolderSetSeed | null;
  nodes: TaxNode[];
  maxLeaf: number | null;
  initialName: string;
  initialCategory: string | null;
  blocked?: string;
  pending: boolean;
  operationError: string;
  onClose: () => void;
  onCreate: (title: string, category: string | null, paths?: string[], previewRevision?: string) => Promise<void>;
  onCreateCategory?: (label: string, parent: string | null) => Promise<string>;
}) {
  const folderRead = useRead('setFolder', folder ? [folder.path] : null);
  const preview = folder && folderRead.resource.state === 'ready' ? folderRead.resource.data : null;
  const [title, setTitle] = useState(initialName);
  const titleHint = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState(false);
  const titleEdited = useRef(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const initializedFor = useRef<string | null>(null);
  const [category, chooseCategory] = useState(initialCategory);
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
  const locked = working || pending || loadingFolder;
  const close = () => { if (!busy.current && !pending) onClose(); };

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
      if (locked || busy.current) return;
      if (!title.trim()) {
        setNameError(true);
        titleInput.current?.focus();
        return;
      }
      if (blocked || !effectiveCount) {
        setError(blocked || '請選取素材');
        return;
      }
      busy.current = true;
      setWorking(true);
      setError('');
      void onCreate(title.trim(), category, selectedPaths, preview?.revision).catch(reason => setError(errorMessage(reason))).finally(() => {
        busy.current = false;
        setWorking(false);
      });
    }}>
      {folder ? (
        folderRead.resource.state === 'error' ? <Failure error={folderRead.resource.error} retry={folderRead.retry} />
          : !preview ? <Skeleton variant="rows" thumb count={4} label="讀取資料夾素材…" />
          : <>
            <p className="folder-set-intro">
              {preview.items.length === 0 ? `資料夾「${preview.folder || '根目錄'}」沒有未成組的素材。`
                : `資料夾「${preview.folder || '根目錄'}」`}
            </p>
            {preview.items.length > 0 && <fieldset className="folder-set-members" disabled={locked}>
              <div className="folder-set-head">
                <legend>成員（已選 {number.format(effectiveCount)} / {number.format(preview.items.length)} 件）</legend>
                <span className="folder-set-quick">
                  <button type="button" className="button quiet" disabled={locked}
                    onClick={() => setPicked(new Set(preview.items.map(item => item.path)))}>全選</button>
                  <button type="button" className="button quiet" disabled={locked}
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
        <p>將 {number.format(count)} 件素材組成一組。</p>
      )}
      <label className="gallery-field">組名<input ref={titleInput} value={title} disabled={locked}
        aria-describedby={nameError ? titleHint : undefined} aria-invalid={nameError || undefined}
        onChange={event => { titleEdited.current = true; setTitle(event.target.value); setNameError(false); }} /></label>
      {nameError && <p id={titleHint} className="review-warning" role="alert">請輸入名稱</p>}
      <CategoryDraft label="素材組類別" nodes={nodes} maxLeaf={maxLeaf} value={category} onChange={chooseCategory} disabled={locked} onCreate={onCreateCategory} />
      {(error || operationError) && <p className="review-warning" role="alert">{error || operationError}</p>}
      <div className="plan-actions"><Button disabled={working || pending} onClick={close}>取消</Button>
        <Button type="submit" className="primary" disabled={locked}>{working || pending ? '建立中…' : '建立素材組'}</Button></div>
    </form>
  </Dialog>;
}
