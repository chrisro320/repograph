type Listener = (url: string | null) => void;
interface Job {
  key: string;
  path: string;
  listeners: Set<Listener>;
  url?: string | null;
}

const MEMORY_LIMIT = 128;
const DISK_LIMIT = 256;
const entries = new Map<string, Job>();
const pending = new Set<Job>();
const memory = new Map<string, Job>();
let busy = false;
let scheduled = false;
let opened: Promise<Cache | undefined> | undefined;
let writes = 0;

export function modelThumbnailKey(repo: string, path: string, mtime: string, size: number) {
  const url = new URL('/.repograph-model-thumbnail', window.location.origin);
  url.search = new URLSearchParams({ v: '1', repo, path, mtime, size: String(size) }).toString();
  return url.href;
}

async function readImage(cache: Cache | undefined, key: string) {
  try {
    const response = await cache?.match(key);
    return await response?.blob();
  } catch {
    return undefined;
  }
}

async function storeImage(cache: Cache, key: string, image: Blob) {
  try {
    await cache.put(key, new Response(image));
    if (writes++ % 16 === 0) {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - DISK_LIMIT)).map(old => cache.delete(old)));
    }
  } catch {
    // The in-memory thumbnail remains usable if storage is unavailable or full.
  }
}

function trimMemory() {
  for (const [key, job] of memory) {
    if (memory.size <= MEMORY_LIMIT) break;
    if (job.listeners.size) continue;
    if (job.url) URL.revokeObjectURL(job.url);
    memory.delete(key);
    entries.delete(key);
  }
}

function finish(job: Job, url: string | null) {
  job.url = url;
  memory.set(job.key, job);
  for (const listener of job.listeners) listener(url);
  trimMemory();
}

async function process(job: Job) {
  try {
    const cache = await (opened ??= Promise.resolve().then(() => window.caches?.open('repograph-model-thumbnails')).catch(() => undefined));
    const cached = await readImage(cache, job.key);
    if (cached) {
      finish(job, URL.createObjectURL(cached));
      return;
    }
    if (!job.listeners.size) return;
    if (!window.WebGL2RenderingContext) {
      finish(job, null);
      return;
    }
    // This browser-only renderer initializes WebGL; don't load it for cached images or ordinary media.
    const { renderModelThumbnail } = await import('./renderModelThumbnail');
    if (!job.listeners.size) return;
    const image = await renderModelThumbnail(job.path);
    finish(job, URL.createObjectURL(image));
    if (cache) await storeImage(cache, job.key, image);
  } catch {
    finish(job, null);
  } finally {
    if (job.url === undefined) entries.delete(job.key);
    busy = false;
    schedule();
  }
}

function schedule() {
  if (busy || scheduled || !pending.size) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const job = pending.values().next().value;
    if (!job) return;
    pending.delete(job);
    busy = true;
    void process(job);
  });
}

export function subscribeModelThumbnail(key: string, path: string, listener: Listener) {
  let job = entries.get(key);
  if (!job) {
    job = { key, path, listeners: new Set() };
    entries.set(key, job);
    pending.add(job);
  }
  const { listeners, url } = job;
  listeners.add(listener);
  if (url !== undefined) {
    memory.delete(key);
    memory.set(key, job);
    listener(url);
  } else schedule();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && pending.delete(job)) entries.delete(key);
    trimMemory();
  };
}
