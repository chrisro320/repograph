import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { ComponentType } from 'react';
import { galleryFilterParams } from '../features/assets/galleryQuery';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { rememberedHref } from './navigationHistory';
import { preparableScreens } from './registry';
import type { PreparableView, ScreenProps } from './registry';

type Screen = ComponentType<ScreenProps>;
type Slot = { hash: string; screen: Screen; previewTarget?: ScreenProps['previewTarget']; scanVersion?: number };
const primaryPrepared = ['overview', 'assets'] as const;
const waitLimit = 2000;
const initial: { view: View | null; slots: Partial<Record<View, Slot>> } = { view: null, slots: {} };

export function useScreenPresentation(hash: string, scanVersion: number, repoRoot: string) {
  const [frame, setFrame] = useState(initial);
  const [firstShown, setFirstShown] = useState<View | null>(null);
  const [deferred, setDeferred] = useState<string>();
  const [failure, setFailure] = useState<{ hash: string; error: unknown }>();
  const [attempt, setAttempt] = useState(0);
  const shown = useCallback((view: View) => setFirstShown(first => first ?? view), []);
  const retry = () => { setFailure(undefined); setAttempt(value => value + 1); };

  useLayoutEffect(() => {
    if (!scanVersion) return;
    const { view, params } = parseHash(hash);
    const existing = frame.slots[view];
    const fileDetail = ((view === 'assets' || view === 'tree') && !!params.get('path')) ||
      (view === 'assets' && !!params.get('set') && !!params.get('preview'));
    if (frame.view === view && existing?.hash === hash && (!fileDetail || existing.scanVersion === scanVersion)) return;
    setDeferred(undefined);
    setFailure(undefined);
    function present(screen: Screen, previewTarget?: ScreenProps['previewTarget']) {
      setFrame(current => ({ view, slots: { ...current.slots, [view]: { hash, screen, previewTarget, scanVersion } } }));
      setDeferred(undefined);
      setFailure(undefined);
    }
    const detailOnly = !!existing && frame.view === view && view === 'assets' &&
      galleryFilterParams(params).toString() === galleryFilterParams(parseHash(existing.hash).params).toString();
    if (existing && frame.view === view && (view === 'overview' || detailOnly && !fileDetail)) {
      present(existing.screen);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let screen: Screen | undefined;
    let expired = false;
    const deadline = fileDetail ? undefined : window.setTimeout(() => {
      expired = true;
      if (screen) present(screen);
      else setDeferred(hash);
    }, waitLimit);
    void preparableScreens[view]().then(async loaded => {
      if (signal.aborted) return;
      screen = loaded.screen;
      if (expired) present(screen);
      else {
        let previewTarget;
        try {
          previewTarget = await loaded.prepare(params, repoRoot, signal, detailOnly);
        } finally {
          if (!expired && !signal.aborted) present(screen, previewTarget ?? undefined);
        }
      }
    }).catch(error => {
      if (!screen && !signal.aborted) setFailure({ hash, error });
    }).finally(() => window.clearTimeout(deadline));
    return () => { controller.abort(); window.clearTimeout(deadline); };
  }, [hash, scanVersion, repoRoot, attempt]);

  useEffect(() => {
    if (!firstShown || !repoRoot) return;
    const controller = new AbortController();
    const { signal } = controller;
    const warm = () => {
      for (const view of primaryPrepared) {
        if (view === firstShown) continue;
        const hash = rememberedHref(href(view));
        void warmScreen(view, hash);
      }
    };
    async function warmScreen(view: PreparableView, hash: string) {
      try {
        const { screen, prepare } = await preparableScreens[view]();
        if (signal.aborted) return;
        const previewTarget = await prepare(parseHash(hash).params, repoRoot, signal);
        if (!signal.aborted) setFrame(current => current.slots[view] ? current :
          { ...current, slots: { ...current.slots, [view]: { hash, screen, previewTarget: previewTarget ?? undefined, scanVersion } } });
      } catch { return; }
    }
    const idle = typeof window.requestIdleCallback === 'function';
    const scheduled = idle ? window.requestIdleCallback(warm) : window.requestAnimationFrame(warm);
    return () => {
      controller.abort();
      if (idle) window.cancelIdleCallback(scheduled);
      else window.cancelAnimationFrame(scheduled);
    };
  }, [firstShown, repoRoot]);

  const load = !!scanVersion && (deferred === hash || (!frame.view && failure?.hash !== hash));
  const error = failure?.hash === hash ? failure : undefined;
  const active = load || error ? null : frame.view;
  return { active, slots: frame.slots, load, error, retry, shown, firstShown };
}
