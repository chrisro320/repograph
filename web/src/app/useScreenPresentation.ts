import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { ComponentType } from 'react';
import { RequestError } from '../api';
import { galleryFilterParams } from '../features/assets/galleryQuery';
import { href, parseHash } from '../routes';
import type { View } from '../routes';
import { forgetNavigation, navigationKey, rememberedHref } from './navigationHistory';
import { preparableScreens } from './registry';
import type { PreparableView, ScreenProps } from './registry';

type Screen = ComponentType<ScreenProps>;
type Slot = { hash: string; screen: Screen };
const primaryPrepared = ['overview', 'assets'] as const;
const initial: { view: View | null; slots: Partial<Record<View, Slot>> } = { view: null, slots: {} };

export function useScreenPresentation(hash: string, scanVersion: number, repoRoot: string) {
  const [frame, setFrame] = useState(initial);
  const [firstShown, setFirstShown] = useState<View | null>(null);
  const [waiting, setWaiting] = useState<string>();
  const [failure, setFailure] = useState<{ hash: string; error: unknown }>();
  const [attempt, setAttempt] = useState(0);
  const shown = useCallback((view: View) => setFirstShown(first => first ?? view), []);
  const retry = () => { setFailure(undefined); setAttempt(value => value + 1); };

  useLayoutEffect(() => {
    if (!scanVersion) return;
    const { view, params } = parseHash(hash);
    const existing = frame.slots[view];
    if (frame.view === view && existing?.hash === hash) return;
    const previous = existing && parseHash(existing.hash).params;
    setWaiting(undefined);
    setFailure(undefined);
    function present(screen: Screen) {
      setFrame(current => ({ view, slots: { ...current.slots, [view]: { hash, screen } } }));
      setWaiting(undefined);
      setFailure(undefined);
    }
    if (existing && previous && frame.view === view && (view === 'overview' || (view === 'assets' &&
      galleryFilterParams(params).toString() === galleryFilterParams(previous).toString() &&
      (!params.get('preview') || previous.get('preview'))))) {
      present(existing.screen);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = window.setTimeout(() => setWaiting(hash), 350);
    void preparableScreens[view]().then(async ({ screen, prepare }) => {
      if (signal.aborted) return;
      await prepare(params, repoRoot, signal);
      if (!signal.aborted) present(screen);
    }).catch(error => {
      if (signal.aborted) return;
      const root = navigationKey(hash) ?? href(view);
      if (error instanceof RequestError && error.status === 404 && root !== hash) {
        forgetNavigation(root);
        window.location.replace(root);
        return;
      }
      setWaiting(undefined);
      setFailure({ hash, error });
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
        await prepare(parseHash(hash).params, repoRoot, signal);
        if (!signal.aborted) setFrame(current => current.slots[view] ? current :
          { ...current, slots: { ...current.slots, [view]: { hash, screen } } });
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

  const load = !!scanVersion && !frame.view && failure?.hash !== hash;
  const error = failure?.hash === hash ? failure : undefined;
  return { active: frame.view, slots: frame.slots, load, waiting: waiting === hash, error, retry, shown, firstShown };
}
