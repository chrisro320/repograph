import type { PreviewerInfo, PreviewSession, PreviewSwap, PreviewWriteResult, TreeNode } from '@contract';
import { isUnder } from './treeState';

export type PreviewRow = Pick<TreeNode, 'path' | 'type'>;

export type PreviewWriteIntent = { type: 'apply'; trial: number } | { type: 'undo'; swapId: string };
export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const original = 'original';

function extension(path: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function supports(ext: string, extensions: readonly string[]) {
  return !!ext && extensions.some(value => value.toLowerCase().replace(/^\./u, '') === ext);
}

export function scenePreviewer(node: PreviewRow | undefined, previewers: readonly PreviewerInfo[] | undefined) {
  if (node?.type !== 'file') return undefined;
  const ext = extension(node.path);
  return previewers?.find(({ enabled, description, error }) => enabled && !error && description?.requirements.every(item => item.ok)
    && supports(ext, description.scene_extensions));
}

function inside(path: string, root: string) {
  return isUnder(path, root) && !path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..');
}

export function canDragPreview(candidate: PreviewRow, session: Pick<PreviewSession, 'root' | 'target_extensions' | 'original' | 'fatal'>) {
  return !session.fatal && session.original.still_trial !== null && candidate.type === 'file' && inside(candidate.path, session.root)
    && supports(extension(candidate.path), session.target_extensions);
}

export function previewDrop(candidate: PreviewRow, target: PreviewRow,
  session: Pick<PreviewSession, 'root' | 'target' | 'target_extensions' | 'original' | 'fatal'>): { valid: boolean; text: string } {
  if (session.fatal) return { valid: false, text: '場景預覽已結束' };
  if (session.original.still_trial === null) return { valid: false, text: '等原版畫面出來後再拖' };
  if (!inside(candidate.path, session.root) || !inside(target.path, session.root)) return { valid: false, text: '只能試換預覽根目錄內的檔案' };
  if (candidate.type !== 'file' || target.type !== 'file') return { valid: false, text: '只能試換檔案，不能試換資料夾' };
  const ext = extension(candidate.path);
  if (!supports(ext, session.target_extensions) || ext !== extension(target.path)) {
    const allowed = ext && supports(ext, session.target_extensions) ? `.${ext}` : session.target_extensions.map(value => `.${value.replace(/^\./u, '')}`).join('、');
    return { valid: false, text: `只能換成 ${allowed} 檔` };
  }
  if (session.target && session.target !== target.path) return { valid: false, text: `這次比較的目標是 ${fileName(session.target)}，要換目標請先重新開始` };
  if (candidate.path === target.path) return { valid: false, text: '候選檔和目標檔不能是同一個檔案' };
  return { valid: true, text: `用 ${fileName(candidate.path)} 試換 ${fileName(target.path)}` };
}

export function previewKeyLabel(key: string) {
  return key === original ? '原版' : key;
}

export function previewStatusLine({ current, shown, fatal }: Pick<PreviewSession, 'current' | 'shown' | 'fatal'>,
  displayedKey = shown?.key) {
  const label = previewKeyLabel(current.key);
  const failure = fatal || (current.state === 'failed' ? `${label} 載入失敗：${current.message ?? '未能產生場景畫面'}` : null);
  if (failure) return `${failure}${displayedKey ? ` · 目前顯示 ${previewKeyLabel(displayedKey)}` : ''}`;
  if (current.trial === shown?.trial) return '';
  if (current.state === 'importing') return `正在匯入 ${label}…`;
  if (current.state === 'loading') return `正在重載場景 ${label}…`;
  return '';
}

export function previewComparisonCandidate({ current, shown, candidates }: Pick<PreviewSession, 'current' | 'shown' | 'candidates'>) {
  if (current.state === 'failed') return shown && shown.key !== original ? shown : null;
  const selected = candidates.find(candidate => candidate.key === current.key);
  return selected && selected.still_trial !== null ? { key: selected.key, trial: selected.still_trial } : null;
}

export function previewApplyAction({ current, target, read_only, applicable, fatal }: Pick<PreviewSession,
  'current' | 'target' | 'read_only' | 'applicable' | 'fatal'>) {
  const label = current.key !== original && target ? `套用 ${current.key} 到 ${fileName(target)}` : '套用試換版';
  if (applicable) return { label, reason: null };
  if (read_only) return { label, reason: '唯讀模式不能套用' };
  if (fatal) return { label, reason: '場景預覽已結束' };
  if (current.key === original) return { label, reason: '請先選擇試換版' };
  if (current.state === 'failed') return { label, reason: `${current.key} 載入失敗，無法套用` };
  if (current.state !== 'ready') return { label, reason: `${current.key} 還在載入` };
  return { label, reason: `${current.key} 已套用`, alreadyApplied: true };
}

export function latestUndoablePreviewSwap(swaps: readonly PreviewSwap[] | undefined) {
  return swaps?.find(swap => swap.undoable);
}

export function previewWriteText({ swap, refreshed, refresh_error }: PreviewWriteResult, key?: string) {
  const target = fileName(swap.target);
  const restored = swap.state === 'restored';
  return {
    done: restored ? `已復原 ${target}` : `已套用 ${key ?? fileName(swap.candidate)}`,
    written: !restored && !refreshed ? `已寫入 ${target}` : null,
    warning: refreshed ? null : `重新整理失敗：${refresh_error ?? '請手動重新整理專案。'}`,
  };
}
