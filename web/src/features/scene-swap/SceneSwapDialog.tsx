import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import type { PreviewerDescription } from '@contract';
import { api } from '../../api';
import { usePreviewSession, usePreviewStills, useRead, useScanVersion } from '../../api/hooks';
import { Button } from '../../design/ui';
import { CandidateGrid, CandidatePicker, SwapModal, SwapThumb } from './SceneSwapCards';
import { SceneChoices, SceneOptions, SceneStage } from './SceneSwapStage';
import { fileName, previewError, sceneName, sceneSelection, stageView, writeView } from './sceneSwapState';
import type { PaintedFrame, SwapReceipt } from './sceneSwapState';

export function SceneSwapDialog({ path, image, mtime, description, readOnly, onClose }: {
  path: string; image: boolean; mtime?: string; description: PreviewerDescription; readOnly: boolean; onClose: () => void;
}) {
  const { resource: lookup } = useRead('previewScenes', [path]);
  const { resource: suggestions } = useRead('previewCandidates', [path]);
  const { resource: swaps } = useRead('previewSwaps', [path]);
  const { resource: target } = useRead('asset', image ? [path] : null);
  const thumbVersion = String(useScanVersion());
  const [choice, setChoice] = useState<string>();
  const [restart, setRestart] = useState(0);
  const selection = lookup.state === 'ready' ? sceneSelection(lookup.data, choice) : undefined;
  const scene = selection?.selected;
  const { snapshot: session, issue, trial, write } = usePreviewSession(lookup.state === 'ready' ? lookup.data.previewer : undefined, scene, restart);
  const [painted, setPainted] = useState<PaintedFrame>();
  const [originalId, setOriginalId] = useState<string>();
  const [held, setHeld] = useState(false);
  const [picking, setPicking] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const [aliases, setAliases] = useState<{ id: string; files: Map<string, string> }>();
  const [request, setRequest] = useState<{ path: string; run?: Pick<PaintedFrame, 'id' | 'trial'> }>();
  const pendingFile = request && !request.run ? request.path : undefined;
  const [applyAfter, setApplyAfter] = useState<PaintedFrame>();
  const [historyId, setHistoryId] = useState<string | null>();
  if (historyId === undefined && swaps.state === 'ready') setHistoryId(swaps.data.swaps[0]?.id ?? null);
  const [writing, setWriting] = useState(false);
  const [receipt, setReceipt] = useState<SwapReceipt>();
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const applied = useRef<{ swap: string; session: string }>(null);
  const stillTrials = useMemo(() => {
    const kept: number[] = [];
    if (session?.original.still_trial != null) kept.push(session.original.still_trial);
    if (session?.shown) kept.push(session.shown.trial);
    if (!image && session) for (const item of session.candidates) if (item.still_trial !== null) kept.push(item.still_trial);
    return kept;
  }, [image, session?.original.still_trial, session?.shown, session?.candidates]);
  const stills = usePreviewStills(session?.id ?? '', stillTrials);
  const candidates = useMemo(() => {
    const entries = new Map(session?.candidates.map(item => [item.path, item]));
    if (session && aliases?.id === session.id) {
      for (const [file, key] of aliases.files) {
        const candidate = session.candidates.find(item => item.key === key);
        if (candidate) entries.set(file, candidate);
      }
    }
    return entries;
  }, [session?.id, session?.candidates, aliases]);
  const files = useMemo(() => [...new Set([...(suggestions.state === 'ready' ? suggestions.data.files : []), ...added])], [suggestions.state === 'ready' ? suggestions.data : null, added]);
  const comparing = held && !!session && originalId === session.id;
  const stage = stageView(session, painted, comparing, request);
  const unwritable = readOnly || !!session?.read_only;
  const outcome = writeView(receipt, swaps.state === 'ready' ? swaps.data.swaps : undefined, unwritable, historyId);
  const active = !!session && !issue?.ended && !session.fatal;
  const canChoose = active && originalId === session.id && !writing && !pendingFile && receipt?.state !== 'applied';
  const stageIssue = lookup.state === 'error' ? previewError(lookup.error) : issue?.error ? previewError(issue.error)
    : issue?.ended ? '遊戲畫面已關閉。' : session?.fatal ?? (!scene && !selection?.needsChoice && lookup.state === 'ready'
      ? '找不到可以開啟的場景。' : session?.current.key === 'original' && session.current.state === 'failed' ? session.current.message ?? '無法打開遊戲畫面。' : undefined);

  function chooseScene(next: string) {
    if (busy.current) return;
    setError(undefined);
    setHeld(false);
    setChoice(next);
  }

  async function showCandidate(file: string, key = candidates.get(file)?.key) {
    setRequest({ path: file });
    try {
      const next = await trial(() => key ? api.selectPreview({ key }) : api.previewTrial({ target: path, candidate: file }));
      setRequest(next && { path: file, run: { id: next.id, trial: next.current.trial } });
      return next;
    } catch (reason) {
      setRequest(undefined);
      throw reason;
    }
  }

  async function chooseCandidate(candidate: string, add = false) {
    if (!canChoose || busy.current) return;
    busy.current = true;
    if (add) {
      if (!files.includes(candidate)) setAdded([...added, candidate]);
      setPicking(false);
    }
    setError(undefined);
    if (receipt?.state === 'restored') setReceipt(undefined);
    try {
      const next = await showCandidate(candidate);
      if (next?.candidates.some(item => item.key === next.current.key && item.path !== candidate) && !candidates.has(candidate)) {
        setAliases({ id: next.id, files: new Map([...(aliases?.id === next.id ? aliases.files : []), [candidate, next.current.key]]) });
      }
    } catch (reason) { setError(previewError(reason)); }
    finally { busy.current = false; }
  }

  function endWrite() {
    busy.current = false;
    setWriting(false);
  }

  async function applyReady(ready: PaintedFrame) {
    try {
      const result = await write(() => api.applyPreview({ trial: ready.trial }));
      applied.current = { swap: result.swap.id, session: ready.id };
      setReceipt({ state: 'applied', key: ready.key });
      if (result.refresh_error) setError(result.refresh_error);
    } catch (reason) { setError(previewError(reason)); }
    finally { endWrite(); }
  }

  const finishApply = useEffectEvent(applyReady);
  useEffect(() => {
    if (!applyAfter) return;
    if (!active || unwritable || session.id !== applyAfter.id || session.current.trial !== applyAfter.trial ||
      session.current.key !== applyAfter.key || session.current.state === 'failed') {
      setApplyAfter(undefined);
      if (session?.current.state === 'failed') setError(session.current.message ?? undefined);
      endWrite();
    } else if (session.current.state === 'ready') {
      setApplyAfter(undefined);
      if (session.applicable && session.shown?.trial === applyAfter.trial) void finishApply(applyAfter);
      else endWrite();
    }
  }, [active, unwritable, session, applyAfter]);

  async function save(kind: 'apply' | 'undo') {
    if (busy.current || unwritable) return;
    const undo = outcome.undo;
    const ready = active ? stage.apply : undefined;
    if (kind === 'undo' ? !undo : !ready) return;
    busy.current = true;
    setWriting(true);
    setError(undefined);
    if (historyId === undefined) setHistoryId(null);
    try {
      if (kind === 'apply' && ready && session) {
        if (ready.kind === 'shown') {
          await applyReady({ id: session.id, trial: ready.trial, key: ready.key });
          return;
        }
        const next = await showCandidate(ready.path, ready.key);
        if (next) {
          setApplyAfter({ id: next.id, trial: next.current.trial, key: ready.key });
          return;
        }
      } else if (undo) {
        const result = await write(() => api.undoPreview({ swap_id: undo.id }));
        if (session && (applied.current?.swap !== undo.id || applied.current.session !== session.id)) {
          setHeld(false);
          setRestart(value => value + 1);
        }
        applied.current = null;
        setReceipt({ state: 'restored' });
        if (result.refresh_error) setError(result.refresh_error);
      }
    } catch (reason) { setError(previewError(reason)); }
    endWrite();
  }

  const title = scene ? `在遊戲裡試換：${sceneName(scene)}` : '在遊戲裡試換';
  const file = fileName(path);
  const candidateError = session?.current.key !== 'original' ? stage.failure : null;
  const suggestionError = suggestions.state === 'error' ? previewError(suggestions.error) : undefined;
  return <SwapModal className="scene-swap-full" title={title} onClose={onClose}
    actions={selection && selection.options.length > 1 && <SceneOptions {...selection} choose={chooseScene} disabled={writing || !!pendingFile} />}>
    <div className="scene-swap-body">
      <SceneStage width={session?.width ?? description.width} height={session?.height ?? description.height}
        session={session} stills={stills} comparing={comparing} compare={setHeld} visible={stage.visible} caption={stage.caption} issue={stageIssue}
        choice={selection?.needsChoice && <SceneChoices options={selection.options} choose={chooseScene} />}
        onPaint={setPainted} onOriginal={setOriginalId} />
      <aside className="scene-swap-rail">
        <section className="scene-swap-target">
          <h3>要換的東西</h3>
          <div className="scene-swap-target-card">
            <SwapThumb path={path} image={image} version={target.state === 'ready' ? target.data.mtime : mtime ?? thumbVersion} stills={stills}
              trial={image ? null : session?.original.still_trial} />
            <div><strong title={path}>{file}</strong><small>遊戲現在用的這個</small></div>
            <div className="scene-swap-history" role="status">{outcome.history && <>
              <small title={outcome.history.candidate}>之前換成了 {fileName(outcome.history.candidate)}</small>
              <Button className="quiet" disabled={writing || !!pendingFile} onClick={() => void save('undo')}>還原</Button>
            </>}</div>
          </div>
        </section>
        <section className="scene-swap-candidates">
          <h3>點一下，換上去看看</h3>
          <div className="scene-swap-candidate-scroll"><CandidateGrid files={files} candidates={candidates} image={image} version={thumbVersion} stills={stills}
            selected={session?.current.key} loading={stage.swapping} pending={pendingFile} disabled={!canChoose}
            choose={candidate => void chooseCandidate(candidate)} add={() => setPicking(true)} /></div>
          <p className="scene-swap-candidate-note" role="status" title={candidateError ?? suggestionError}>{candidateError ?? suggestionError}</p>
        </section>
      </aside>
    </div>
    <footer className="scene-swap-footer">
      <div className="scene-swap-feedback">
        <p role="status">{outcome.message}</p>
        <p role={error ? 'alert' : undefined} title={error}>{error ?? (unwritable ? '唯讀模式不能換上去' : '')}</p>
      </div>
      <div className="scene-swap-footer-actions">
        {receipt?.state === 'applied' ? <>
          <Button disabled={!outcome.undo || writing} onClick={() => void save('undo')}><Undo2 size={15} aria-hidden="true" />還原</Button>
          <Button className="primary" onClick={onClose}>完成</Button>
        </> : <>
          <Button onClick={onClose}>不換了</Button>
          <Button className="primary" disabled={!active || !stage.apply || unwritable || writing} onClick={() => void save('apply')}>
            {stage.applyLabel}
          </Button>
        </>}
      </div>
    </footer>
    {picking && <CandidatePicker path={path} image={image} version={thumbVersion} stills={stills} choose={candidate => void chooseCandidate(candidate, true)} onClose={() => setPicking(false)} />}
  </SwapModal>;
}
