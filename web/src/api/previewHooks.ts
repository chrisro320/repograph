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

let previewCommands = Promise.resolve();

function enqueue<T>(command: () => Promise<T>) {
  const result = previewCommands.then(command);
  previewCommands = result.then(() => {}, () => {});
  return result;
}

export function usePreviewSession(previewer: string | undefined, scene: string | undefined, restart: number) {
  const current = useRef<PreviewSession | null>(null);
  const [snapshot, setSnapshot] = useState<PreviewSession | null>(null);
  const [issue, setIssue] = useState<{ error?: unknown; ended?: boolean }>();

  const accept = useCallback((next: PreviewSession) => {
    current.current = next;
    setSnapshot(next);
  }, []);

  useLayoutEffect(() => {
    current.current = null;
    setSnapshot(null);
    setIssue(undefined);
    if (!previewer || !scene) return;
    const controller = new AbortController();
    const { signal } = controller;
    let owned: string | undefined;

    async function poll(id: string) {
      while (!signal.aborted && current.current?.id === id && !current.current.fatal) {
        try {
          const next = await state.api.previewSession(current.current.version, signal);
          if (signal.aborted) return;
          if (next?.id !== id) {
            owned = undefined;
            setIssue({ ended: true });
            return;
          }
          if (next.version > current.current.version) accept(next);
          setIssue(undefined);
        } catch (error) {
          if (signal.aborted) return;
          setIssue({ error });
          await pause(1000, signal);
        }
      }
    }

    void enqueue(async () => {
      if (signal.aborted) return;
      try {
        const next = await state.api.openPreview({ previewer, scene });
        owned = next.id;
        if (!signal.aborted) {
          accept(next);
          void poll(next.id);
        }
      } catch (error) {
        if (!signal.aborted) setIssue({ error });
      }
    });
    return () => {
      controller.abort();
      current.current = null;
      void enqueue(async () => { if (owned) await state.api.closePreview(); }).catch(() => {});
    };
  }, [previewer, scene, restart, accept]);

  const trial = (command: (session: PreviewSession) => Promise<PreviewSession>) => enqueue(async () => {
    const before = current.current;
    if (!snapshot || before?.id !== snapshot.id || before.fatal) return;
    const next = await command(before);
    const latest = current.current;
    if (latest?.id === next.id && latest.version < next.version) accept(next);
    if (latest?.id === next.id) return next;
  });

  return { snapshot, issue, trial, write: enqueue };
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

export function usePreviewFrame(trial: number | null, live: boolean, still: PreviewStillSource,
  draw: (frame: ImageBitmap) => void, failure?: (error: unknown) => void) {
  const receive = useEffectEvent(draw);
  const report = useEffectEvent((error: unknown) => failure?.(error));
  const lastLive = useRef(-Infinity);
  const painted = useRef<{ still: PreviewStillSource; trial: number }>(null);
  useLayoutEffect(() => {
    if (trial === null) return;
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
  }, [trial, live, still]);
}
