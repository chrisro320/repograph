import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PreviewSession } from '@contract';
import { state } from './runtime';

function pause(ms: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(finish, ms);
  function finish() {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  }
  signal.addEventListener('abort', finish, { once: true });
  return promise;
}

export function usePreviewSession(scene: string | null) {
  const current = useRef<PreviewSession | null>(null);
  const [snapshot, setSnapshot] = useState<PreviewSession | null>(null);
  const [openedId, setOpenedId] = useState<string>();
  const [issue, setIssue] = useState<{ scene: string; error?: unknown; ended?: boolean }>();

  const accept = useCallback((next: PreviewSession, opened = false) => {
    if (!opened && (next.id !== current.current?.id || next.version <= current.current.version)) return;
    current.current = next;
    setSnapshot(next);
    if (opened) {
      setOpenedId(next.id);
      setIssue(undefined);
    }
  }, []);

  const forget = useCallback(() => {
    current.current = null;
    setSnapshot(null);
    setIssue(undefined);
  }, []);

  useLayoutEffect(() => {
    if (!scene) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function poll(path: string) {
      while (!signal.aborted) {
        const prior = current.current;
        const before = prior?.scene === path ? prior : null;
        if (before?.fatal) return;
        try {
          const next = await state.api.previewSession(before?.version, signal);
          if (signal.aborted || current.current?.id !== prior?.id) return;
          if (!next || next.scene !== path || (before && next.id !== before.id)) {
            setIssue({ scene: path, ended: true });
            return;
          }
          if (!before) {
            current.current = next;
            setSnapshot(next);
          } else accept(next);
          setIssue(undefined);
        } catch (error) {
          if (signal.aborted || current.current?.id !== prior?.id) return;
          setIssue({ scene: path, error });
          await pause(1000, signal);
        }
      }
    }
    void poll(scene);
    return () => controller.abort();
  }, [scene, openedId, accept]);

  return { current, accept, forget, snapshot,
    issue: issue?.scene === scene ? issue : undefined };
}

export type PreviewStillSource = (trial: number) => Promise<Blob>;

export function usePreviewStills(sessionId: string, kept: readonly number[]): PreviewStillSource {
  const stills = useMemo(() => new Map<number, Promise<Blob>>(), [sessionId]);
  useLayoutEffect(() => {
    for (const trial of stills.keys()) if (!kept.includes(trial)) stills.delete(trial);
  }, [kept, stills]);
  return useCallback((trial: number) => {
    let blob = stills.get(trial);
    if (!blob) {
      blob = state.api.previewFrame(trial, 'still');
      stills.set(trial, blob);
      const request = blob;
      void request.catch(() => { if (stills.get(trial) === request) stills.delete(trial); });
    }
    return blob;
  }, [stills]);
}

export function usePreviewFrame(trial: number | null, live: boolean, visible: boolean,
  still: PreviewStillSource, draw: (frame: ImageBitmap) => void, failure?: (error: unknown) => void) {
  const receive = useEffectEvent(draw);
  const report = useEffectEvent((error: unknown) => failure?.(error));
  const lastLive = useRef(-Infinity);
  const painted = useRef<{ still: PreviewStillSource; trial: number }>(null);
  useLayoutEffect(() => {
    if (trial === null || !visible) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function decode(n: number, blob: Promise<Blob>) {
      const bytes = await blob;
      if (signal.aborted) return;
      const frame = await createImageBitmap(bytes);
      if (signal.aborted) { frame.close(); return; }
      receive(frame);
      if (painted.current?.still !== still || painted.current.trial !== n) painted.current = { still, trial: n };
    }
    async function render(n: number) {
      if (painted.current?.still !== still || painted.current.trial !== n) {
        try { await decode(n, still(n)); }
        catch (error) { if (!signal.aborted) report(error); }
      }
      if (!live) return;
      while (!signal.aborted) {
        if (document.visibilityState !== 'visible') return;
        const remaining = 100 - (performance.now() - lastLive.current);
        if (remaining > 0) await pause(remaining, signal);
        if (signal.aborted || document.visibilityState !== 'visible') return;
        lastLive.current = performance.now();
        try { await decode(n, state.api.previewFrame(n, 'live', signal)); }
        catch {}
      }
    }
    void render(trial);
    return () => controller.abort();
  }, [trial, live, visible, still]);
}
