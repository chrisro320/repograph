import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import type { PreviewRunState, PreviewSession } from '@contract';
import { usePreviewFrame, usePreviewStills } from '../../api/hooks';
import type { PreviewStillSource } from '../../api/hooks';
import { Button, PanelHeading, Tag } from '../../design/ui';
import { ScenePreviewWrites } from './ScenePreviewWrites';
import type { ScenePreviewWriteControls } from './ScenePreviewWrites';
import { fileName, previewComparisonCandidate, previewKeyLabel, previewStatusLine } from './scenePreviewState';
import { previewError } from './useTreePreview';

const stateLabels: Record<PreviewRunState | 'untried', string> = {
  importing: '匯入中', loading: '重載中', ready: '就緒', failed: '載入失敗', untried: '尚未載入',
};

function useViewportFrame() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current!;
    let intersects = false;
    function update() { setVisible(intersects && document.visibilityState === 'visible'); }
    const observer = new IntersectionObserver(([entry]) => {
      intersects = entry.isIntersecting;
      update();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', update);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', update); };
  }, []);
  return { ref, visible };
}

function usePaintedCanvas() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef<ImageBitmap>(null);
  const size = useRef({ width: 0, height: 0 });

  function paint() {
    const element = canvas.current;
    const frame = latest.current;
    if (!element || !frame) return;
    const { width, height } = size.current;
    if (!width || !height) return;
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    element.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0, width, height);
  }

  useLayoutEffect(() => {
    const element = canvas.current!;
    let resolution: MediaQueryList;
    function resize() {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = window.devicePixelRatio;
      const pixels = { width: Math.round(width * ratio), height: Math.round(height * ratio) };
      if (size.current.width === pixels.width && size.current.height === pixels.height) return;
      size.current = pixels;
      paint();
    }
    function monitorScale() {
      resolution?.removeEventListener('change', monitorScale);
      resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener('change', monitorScale);
      resize();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    monitorScale();
    return () => {
      observer.disconnect();
      resolution.removeEventListener('change', monitorScale);
      latest.current?.close();
      latest.current = null;
    };
  }, []);

  return { canvas, draw: (frame: ImageBitmap) => {
    latest.current?.close();
    latest.current = frame;
    paint();
  } };
}

function CandidateStill({ trial, stills, active, ratio }: { trial: number | null; stills: PreviewStillSource; active: boolean; ratio: string }) {
  const { canvas, draw } = usePaintedCanvas();
  usePreviewFrame(trial, false, active, stills, draw);
  return <div className="scene-candidate-still" style={{ aspectRatio: ratio, inlineSize: `min(100%, calc(var(--scene-still-height) * (${ratio})))` }}>
    <canvas ref={canvas} aria-hidden="true" />
  </div>;
}

interface ScenePreviewProps extends ScenePreviewWriteControls {
  session: PreviewSession;
  opening: boolean;
  active: boolean;
  error?: string;
  onClose: () => void;
  onSelect: (key: string) => void;
}

export function ScenePreview({ session, opening, active, error, onClose, onSelect, readOnly, pendingWrite, changing, onWrite }: ScenePreviewProps) {
  const panel = useRef<HTMLElement>(null);
  const viewport = useViewportFrame();
  const { canvas, draw } = usePaintedCanvas();
  const [painted, setPainted] = useState<{ id: string; scene: string; key: string; label: string; ratio: string }>();
  const [frameError, setFrameError] = useState<{ trial: number; sessionId: string; text: string }>();
  const [comparison, setComparison] = useState<{ sessionId: string; trial: number; side: 'original' | 'candidate' }>();
  const { id, current, shown, target, original, candidates } = session;
  const ratio = `${session.width} / ${session.height}`;
  const closed = !active || !!session.fatal;
  const canChoose = !closed && !opening && !pendingWrite && original.still_trial !== null;
  const compared = previewComparisonCandidate(session);
  const side = compared && comparison?.sessionId === id && comparison.trial === current.trial ? comparison.side : null;
  const frame = side === 'candidate' ? compared : shown;
  const trial = side === 'original' ? original.still_trial : frame?.trial ?? null;
  const shownKey = side === 'original' ? 'original' : frame?.key;
  const shownPath = shownKey && shownKey !== 'original' ? candidates.find(candidate => candidate.key === shownKey)?.path : null;
  const label = shownPath ? `${shownKey}：${fileName(shownPath)}` : shownKey ? previewKeyLabel(shownKey) : '';
  const kept = useMemo(() => {
    const trials = candidates.flatMap(item => item.still_trial === null ? [] : [item.still_trial]);
    if (original.still_trial !== null) trials.push(original.still_trial);
    if (shown) trials.push(shown.trial);
    return trials;
  }, [original.still_trial, candidates, shown]);
  const stills = usePreviewStills(id, kept);

  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }); }, [id]);
  usePreviewFrame(trial, side === null, viewport.visible && !closed, stills, bitmap => {
    draw(bitmap);
    if (shownKey && (painted?.id !== id || painted.label !== label)) {
      setPainted({ id, key: shownKey, label, scene: session.scene, ratio });
    }
    if (frameError) setFrameError(undefined);
  }, issue => {
    if (trial !== null) setFrameError({ trial, sessionId: id, text: previewError(issue) });
  });
  const shownLabel = painted && (painted.id === id ? painted.label : `${fileName(painted.scene)} · ${painted.label}`);
  const status = error ?? (previewStatusLine(session, painted?.id === id ? painted.key : '') ||
    (frameError?.sessionId === id && frameError.trial === trial ? frameError.text : ''));
  const targetLine = target ? `目標：${target}` : original.still_trial === null
    ? '等原版畫面出來後再拖' : '把候選檔拖到目標檔上';
  const compare = canChoose && compared !== null;
  const entries = [{ key: 'original', path: null, state: original.still_trial === null ? 'untried' as const : 'ready' as const,
    still_trial: original.still_trial, message: null }, ...candidates];

  return <section ref={panel} className="scene-preview" tabIndex={-1} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(); }
  }}>
    <PanelHeading kicker="場景預覽" onClose={onClose}>{fileName(session.scene)}</PanelHeading>
    <div className="scene-preview-byline"><Tag className="tag-square">預覽副本</Tag><span title={session.label}>{session.label}</span></div>
    <figure className="scene-frame" style={{ aspectRatio: painted?.ratio ?? ratio }} ref={viewport.ref}>
      <canvas ref={canvas} role="img" aria-label={shownLabel || '場景畫面'} />
      {shownLabel && <figcaption title={shownLabel}>{shownLabel}</figcaption>}
    </figure>
    <div className="scene-preview-lines">
      <p className="scene-preview-status" role="status" title={status || undefined}>{status}</p>
      <p className="scene-preview-target" title={targetLine}>{targetLine}</p>
    </div>
    <div className="scene-preview-toolbar">
      <h3>試換候選</h3>
      <Button disabled={!compare} aria-label="原版 ⇄ 試換版" aria-pressed={side === 'original'} onClick={() => {
        setComparison({ sessionId: id, trial: current.trial, side: side === 'original' ? 'candidate' : 'original' });
      }}>原版 <ArrowLeftRight size={14} aria-hidden="true" /> 試換版</Button>
    </div>
    <ul className="scene-candidates" aria-label="試換候選">
      {entries.map(entry => {
        const isCurrent = entry.key === current.key;
        const state = isCurrent ? current.state : entry.state;
        const name = entry.path ? fileName(entry.path) : '試換前畫面';
        const message = isCurrent ? current.message : entry.message;
        return <li key={`${id}:${entry.key}`}>
          <button type="button" aria-pressed={isCurrent} disabled={!canChoose} onClick={() => onSelect(entry.key)}
            title={`${entry.key === 'original' ? '原版' : `${entry.key}：${name}`} · ${message ?? stateLabels[state]}`}>
            <CandidateStill trial={entry.still_trial} stills={stills} active={!closed} ratio={ratio} />
            <span className="scene-candidate-key">{previewKeyLabel(entry.key)}<small data-state={state}>{stateLabels[state]}</small></span>
            <span className="scene-candidate-name">{name}</span>
          </button>
        </li>;
      })}
    </ul>
    <ScenePreviewWrites key={id} session={session} active={!closed && !opening} readOnly={readOnly} pendingWrite={pendingWrite}
      changing={changing} onWrite={onWrite} />
  </section>;
}
