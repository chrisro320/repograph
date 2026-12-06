type Result = HTMLImageElement | null;
const retained = new Map<string, Result>();
const pending = new Map<string, Promise<void>>();
const listeners = new Map<string, Set<() => void>>();
const capacity = 192;
const done = Promise.resolve();

export function imageState(src: string) {
  const result = retained.get(src);
  return result === undefined ? 'pending' : result === null ? 'failed' : 'ready';
}

export function preparedImage(src: string): Result | undefined {
  return retained.get(src);
}

export function watchImage(src: string, listener: () => void) {
  let subscribed = listeners.get(src);
  if (!subscribed) listeners.set(src, subscribed = new Set());
  subscribed.add(listener);
  return () => {
    subscribed.delete(listener);
    if (!subscribed.size) listeners.delete(src);
  };
}

export function prepareImage(src: string): Promise<void> {
  const result = retained.get(src);
  if (result !== undefined) {
    retained.delete(src);
    retained.set(src, result);
    return done;
  }
  const running = pending.get(src);
  if (running) return running;

  const image = new Image();
  image.src = src;
  function finish(result: Result) {
    pending.delete(src);
    retained.set(src, result);
    if (retained.size > capacity) retained.delete(retained.keys().next().value!);
    listeners.get(src)?.forEach(listener => listener());
  }
  const ready = image.decode().then(() => finish(image), () => finish(null));
  pending.set(src, ready);
  return ready;
}
