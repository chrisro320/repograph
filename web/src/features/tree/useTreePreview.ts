import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PreviewSession } from '@contract';
import { api } from '../../api';
import { usePreviewSession } from '../../api/hooks';
import { parseHash, treePreviewFileHref, treePreviewHref, treePreviewScene } from '../../routes';
import { previewDrop } from './scenePreviewState';
import type { PreviewRow, PreviewWriteIntent } from './scenePreviewState';

function requestedScene() {
  const { view, params } = parseHash(window.location.hash);
  return view === 'tree' ? treePreviewScene(params) : null;
}

function subscribe(update: () => void) {
  window.addEventListener('hashchange', update);
  return () => window.removeEventListener('hashchange', update);
}

export function previewError(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : '無法連線到本機場景預覽服務。';
}

export function useTreePreview(presentedScene: string | null) {
  const scene = useSyncExternalStore(subscribe, requestedScene);
  const { snapshot, issue, current, accept, forget } = usePreviewSession(scene);
  const session = snapshot && snapshot.scene === (scene ?? presentedScene) ? snapshot : null;
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  const [pendingWrite, setPendingWrite] = useState<PreviewWriteIntent['type'] | null>(null);
  const [changing, setChanging] = useState(false);
  const owned = useRef<Pick<PreviewSession, 'id' | 'scene'> | null>(null);
  const mounted = useRef(false);
  const openingRequest = useRef(false);
  const intent = useRef(0);
  const writes = useRef(Promise.resolve());
  const closing = useRef(Promise.resolve());
  const writing = useRef(false);
  const queuedTrials = useRef(0);

  const release = useCallback(() => {
    if (!owned.current) return;
    owned.current = null;
    closing.current = api.closePreview().then(() => {}, cause => {
      if (mounted.current) setError(previewError(cause));
    });
  }, []);

  useLayoutEffect(() => {
    if (scene && session && requestedScene() === scene && !issue?.ended && !session.fatal) owned.current = { id: session.id, scene: session.scene };
  }, [scene, session, issue?.ended]);

  useLayoutEffect(() => {
    if (!scene && !presentedScene) { forget(); return; }
    if (!scene || !issue?.ended || requestedScene() !== scene) return;
    owned.current = null;
    window.location.replace(treePreviewFileHref(parseHash(window.location.hash).params, scene));
  }, [scene, presentedScene, issue?.ended, forget]);

  useLayoutEffect(() => {
    mounted.current = true;
    function navigate() {
      if (parseHash(window.location.hash).view !== 'tree') intent.current++;
      if (owned.current && requestedScene() !== owned.current.scene) release();
    }
    window.addEventListener('hashchange', navigate);
    return () => {
      window.removeEventListener('hashchange', navigate);
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) {
          intent.current++;
          release();
          forget();
        }
      });
    };
  }, [forget, release]);

  async function open(path: string, previewer: string) {
    if (openingRequest.current || (session?.scene === path && !session.fatal && !issue?.ended)) return;
    const previous = requestedScene();
    const generation = ++intent.current;
    const valid = () => mounted.current && intent.current === generation && requestedScene() === previous
      && parseHash(window.location.hash).view === 'tree';
    openingRequest.current = true;
    setOpening(true);
    setError(undefined);
    try {
      await writes.current;
      await closing.current;
      if (!valid()) return;
      const next = await api.openPreview({ scene: path, previewer });
      owned.current = { id: next.id, scene: next.scene };
      if (!valid()) { release(); return; }
      window.location.hash = treePreviewHref(parseHash(window.location.hash).params, path);
      accept(next, true);
    } catch (cause) {
      if (valid()) setError(previewError(cause));
    } finally {
      openingRequest.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  function close() {
    intent.current++;
    release();
    const { view, params } = parseHash(window.location.hash);
    setError(undefined);
    if (view === 'tree' && treePreviewScene(params)) window.location.replace(treePreviewHref(params, null));
  }

  function change(command: (latest: PreviewSession) => Promise<PreviewSession> | undefined) {
    const wanted = owned.current?.id;
    if (!wanted || writing.current || openingRequest.current || session?.fatal || issue?.ended) return;
    const generation = intent.current;
    const valid = () => mounted.current && owned.current?.id === wanted && intent.current === generation;
    queuedTrials.current++;
    setChanging(true);
    writes.current = writes.current.then(async () => {
      const latest = current.current;
      if (!latest || !valid() || latest.fatal) return;
      setError(undefined);
      try {
        const next = await command(latest);
        if (next && valid()) accept(next);
      } catch (cause) {
        if (valid()) setError(previewError(cause));
      }
    }).finally(() => { if (--queuedTrials.current === 0) setChanging(false); });
  }

  function drop(candidate: PreviewRow, target: PreviewRow) {
    change(latest => {
      const verdict = previewDrop(candidate, target, latest);
      if (!verdict.valid) throw new Error(verdict.text);
      return api.previewTrial({ candidate: candidate.path, target: target.path });
    });
  }

  async function write(command: PreviewWriteIntent) {
    const wanted = owned.current?.id;
    if (!wanted || writing.current || queuedTrials.current || openingRequest.current || issue?.ended || !session ||
      session.fatal || session.read_only || requestedScene() !== session.scene) return;
    if (command.type === 'apply' && (!session.applicable || command.trial !== session.current.trial)) return;
    const generation = intent.current;
    writing.current = true;
    setPendingWrite(command.type);
    const operation = writes.current.then(() => {
      if (owned.current?.id !== wanted || intent.current !== generation) return;
      return command.type === 'apply' ? api.applyPreview({ trial: command.trial }) : api.undoPreview({ swap_id: command.swapId });
    });
    writes.current = operation.then(() => {}, () => {});
    try { return await operation; }
    finally { writing.current = false; setPendingWrite(null); }
  }

  return { scene, session, issue, opening, error, open, close, drop, write, pendingWrite, changing,
    select: (key: string) => change(() => api.selectPreview({ key })) };
}
