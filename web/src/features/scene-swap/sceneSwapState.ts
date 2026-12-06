import type { PreviewScenes, PreviewSession, PreviewStatus, PreviewSwap } from '@contract';

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const sceneName = (path: string) => fileName(path).replace(/\.[^.]+$/, '');

export function matchingPreviewer(path: string, status: PreviewStatus | undefined) {
  const ext = /[^.]\.([^.]+)$/.exec(fileName(path))?.[1].toLowerCase();
  return ext ? status?.previewers.find(item => item.enabled &&
    item.description?.target_extensions.some(value => value.replace(/^\./, '').toLowerCase() === ext)) : undefined;
}

export function sceneSelection(scenes: PreviewScenes, choice?: string) {
  const options = [...scenes.using, ...scenes.others];
  const selected = choice && options.includes(choice) ? choice : scenes.using[0];
  return { selected, options, needsChoice: !selected && options.length > 0 };
}

export interface PaintedFrame { id: string; trial: number; key: string }
interface PreviewRequest { path: string; run?: Pick<PaintedFrame, 'id' | 'trial'> }
type ApplyChoice = { kind: 'shown'; key: string; trial: number } | { kind: 'reselect'; key: string; path: string };

export function stageView(session: PreviewSession | null, painted: PaintedFrame | undefined, comparing: boolean, request?: PreviewRequest) {
  const previous = painted?.id === session?.id ? painted : undefined;
  const original = session?.original.still_trial ?? null;
  const current = session?.current;
  const candidate = current?.key !== 'original' ? session?.candidates.find(item => item.key === current?.key) : undefined;
  const loading = current?.state === 'loading' || current?.state === 'importing';
  const swapping = loading || (current?.state === 'ready' && current.trial !== previous?.trial) ? candidate?.key : undefined;
  const run = request?.run;
  const preparingPath = request && !run ? request.path : swapping && candidate
    ? run?.id === session?.id && run?.trial === current?.trial ? request?.path : candidate.path
    : undefined;
  const preparing = preparingPath && fileName(preparingPath);
  const visible = comparing && original !== null ? original : previous?.trial ?? original;
  const visibleCandidate = comparing ? undefined : session?.candidates.find(item => item.key === previous?.key);
  const caption = comparing ? '現在看到：原本的樣子' : preparing ? `正在換上 ${preparing}…` : visibleCandidate
    ? `現在看到：${visibleCandidate.key} ${fileName(visibleCandidate.path)}` : '現在看到：原本的樣子';
  let apply: ApplyChoice | undefined;
  if (!preparing && previous && previous.trial === session?.shown?.trial && visibleCandidate?.state === 'ready') {
    if (current?.state === 'ready' && current.trial === previous.trial && session.applicable) {
      apply = { kind: 'shown', key: visibleCandidate.key, trial: current.trial };
    } else if (current?.state === 'failed' && current.key !== visibleCandidate.key) {
      apply = { kind: 'reselect', key: visibleCandidate.key, path: visibleCandidate.path };
    }
  }
  const applyLabel = visibleCandidate ? `就用 ${visibleCandidate.key}` : '就用這個';
  return { visible, caption, apply, applyLabel, swapping, failure: current?.state === 'failed' ? current.message : null };
}

export type SwapReceipt = { state: 'applied'; key: string } | { state: 'restored' };

export function writeView(receipt: SwapReceipt | undefined, swaps: PreviewSwap[] | undefined, readOnly: boolean, historyId?: string | null) {
  const latest = swaps?.[0];
  const undo = !readOnly && latest?.undoable ? latest : undefined;
  return {
    undo,
    history: receipt?.state !== 'applied' && undo?.id === historyId ? undo : undefined,
    message: receipt?.state === 'applied' ? `已換上 ${receipt.key}，專案裡的檔案已更新` : receipt?.state === 'restored'
      ? '已還原成原本的' : '換上去之後，隨時可以一鍵還原',
  };
}

export function previewError(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '無法連線到本機的遊戲預覽服務。';
}
