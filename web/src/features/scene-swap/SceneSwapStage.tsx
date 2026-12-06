import { useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { Eye } from 'lucide-react';
import type { PreviewSession } from '@contract';
import { usePreviewFrame } from '../../api/hooks';
import type { PreviewStillSource } from '../../api/hooks';
import { Button } from '../../design/ui';
import { previewError, sceneName } from './sceneSwapState';
import type { PaintedFrame } from './sceneSwapState';

function subscribeVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

const visibleDocument = () => document.visibilityState === 'visible';

export function useFrameCanvas(trial: number | null, live: boolean, stills: PreviewStillSource, onPaint?: (trial: number) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [painted, setPainted] = useState<{ trial: number; stills: PreviewStillSource }>();
  const [failure, setFailure] = useState<{ trial: number; error: string }>();
  usePreviewFrame(trial, live, stills, frame => {
    const element = canvas.current!;
    if (element.width !== frame.width) element.width = frame.width;
    if (element.height !== frame.height) element.height = frame.height;
    element.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0);
    frame.close();
    if (trial !== null && (painted?.trial !== trial || painted.stills !== stills)) {
      setPainted({ trial, stills });
      setFailure(undefined);
      onPaint?.(trial);
    }
  }, error => {
    if (trial !== null) setFailure({ trial, error: previewError(error) });
  });
  return { canvas, drawn: painted?.trial ?? null, latest: painted?.stills === stills, error: failure?.trial === trial ? failure.error : undefined };
}

export function SceneStage({ width, height, session, stills, comparing, compare, visible, caption, issue, choice, onPaint, onOriginal }: {
  width: number; height: number; session: PreviewSession | null; stills: PreviewStillSource; comparing: boolean;
  compare: (held: boolean) => void; visible: number | null; caption: string; issue?: string; choice?: ReactNode;
  onPaint: (frame: PaintedFrame) => void; onOriginal: (id: string) => void;
}) {
  const originalTrial = session?.original.still_trial ?? null;
  const shown = session?.shown;
  const viewing = useSyncExternalStore(subscribeVisibility, visibleDocument);
  const original = useFrameCanvas(originalTrial, false, stills, () => { if (session) onOriginal(session.id); });
  const current = useFrameCanvas(shown?.trial ?? null, viewing && !comparing && !session?.fatal && !issue, stills, trial => {
    if (session && shown) onPaint({ id: session.id, trial, key: shown.key });
  });
  const hasFrame = original.drawn !== null || current.drawn !== null;
  const showComparison = comparing && original.latest;
  const showCurrent = current.drawn !== null && !showComparison && (visible === current.drawn || !current.latest);
  const stageMessage = issue || current.error || original.error;
  const compareKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) compare(event.type === 'keydown');
  };
  return <section className="scene-swap-stage" aria-label="遊戲畫面" style={{ '--scene-ratio': width / height } as CSSProperties}>
    <p className="scene-swap-caption" role="status" title={hasFrame ? caption : undefined}>
      {hasFrame && (!original.latest && !choice && !issue ? '正在打開遊戲畫面…' : caption)}
    </p>
    <figure className="scene-swap-screen">
      <canvas ref={original.canvas} className="scene-swap-frame" hidden={original.drawn === null || showCurrent} role="img" aria-label="原本的遊戲畫面" />
      <canvas ref={current.canvas} className="scene-swap-frame" hidden={!showCurrent} role="img" aria-label="目前的遊戲畫面" />
      {choice || (!hasFrame && <p className="scene-swap-stage-message" role={stageMessage ? 'alert' : 'status'}>
        {stageMessage ?? '正在打開遊戲畫面…（第一次會久一點）'}</p>)}
      {hasFrame && stageMessage && <p className="scene-swap-stage-message scene-swap-frame-error" role="alert">{stageMessage}</p>}
    </figure>
    <div className="scene-swap-compare">
      <Button disabled={!original.latest} aria-pressed={showComparison}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          compare(true);
        }} onPointerUp={() => compare(false)} onPointerCancel={() => compare(false)} onLostPointerCapture={() => compare(false)}
        onKeyDown={compareKey} onKeyUp={compareKey} onBlur={() => compare(false)}>
        <Eye size={16} aria-hidden="true" />按住看原本的樣子
      </Button>
    </div>
  </section>;
}

export function SceneChoices({ options, choose }: { options: string[]; choose: (scene: string) => void }) {
  return <div className="scene-swap-scene-choices">
    <p>找不到用到這個檔案的場景，選一個來看：</p>
    <ul>{options.map(path => <li key={path}>
      <button type="button" onClick={() => choose(path)}><strong>{sceneName(path)}</strong><small>{path}</small></button>
    </li>)}</ul>
  </div>;
}

export function SceneOptions({ options, selected, choose, disabled }: {
  options: string[]; selected?: string; choose: (path: string) => void; disabled: boolean;
}) {
  return <label className="scene-swap-select">
    <span>換場景</span>
    <select value={selected ?? ''} disabled={disabled} onChange={event => choose(event.target.value)}>
      {!selected && <option value="" disabled>選擇場景</option>}
      {options.map(path => <option key={path} value={path} title={path}>{sceneName(path)}</option>)}
    </select>
  </label>;
}
