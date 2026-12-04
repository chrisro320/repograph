import type { ModelViewerElement } from '@google/model-viewer';
import { fileBlob } from '../api';
import { createModelViewer, setModelSource } from './modelViewer';

let renderer: ModelViewerElement | undefined;

function thumbnailRenderer() {
  const viewer = createModelViewer();
  viewer.className = 'model-thumbnail-renderer';
  viewer.inert = true;
  viewer.setAttribute('aria-hidden', 'true');
  viewer.cameraOrbit = '35deg 65deg auto';
  return viewer;
}

async function requireEmbeddedResources(blob: Blob) {
  const header = new DataView(await blob.slice(0, 20).arrayBuffer());
  let json = blob;
  if (header.byteLength >= 4 && header.getUint32(0, true) === 0x46546c67) {
    if (header.byteLength < 20 || header.getUint32(4, true) !== 2 || header.getUint32(16, true) !== 0x4e4f534a) throw new Error('Invalid GLB header');
    const end = 20 + header.getUint32(12, true);
    if (end > blob.size) throw new Error('Invalid GLB JSON chunk');
    json = blob.slice(20, end);
  }
  // Three.js can discard a rejected external texture and still report a loaded model.
  const { buffers = [], images = [] } = JSON.parse(await json.text()) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  if ([...buffers, ...images].some(resource => resource.uri !== undefined && !resource.uri.startsWith('data:'))) {
    throw new Error('Model depends on external resources');
  }
}

async function hasVisiblePixels(blob: Blob) {
  const bitmap = await createImageBitmap(blob, { resizeWidth: 32, resizeHeight: 24 });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return false;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
    return false;
  } finally {
    bitmap.close();
  }
}

export async function renderModelThumbnail(path: string) {
  const timeout = AbortSignal.timeout(30_000);
  const model = await fileBlob(path, timeout);
  await requireEmbeddedResources(model);
  timeout.throwIfAborted();

  const viewer = renderer ??= thumbnailRenderer();
  const src = URL.createObjectURL(model);
  const events = new AbortController();
  let frame = 0;
  const options = { once: true, signal: events.signal };
  try {
    const { promise, resolve, reject } = Promise.withResolvers<Blob>();
    timeout.addEventListener('abort', () => reject(timeout.reason), options);
    viewer.addEventListener('error', () => reject(new Error('Could not render model')), options);
    viewer.addEventListener('load', () => {
      // Eager offscreen viewers draw into their own canvas, including when the drawer is open.
      frame = requestAnimationFrame(() => viewer.toBlob({ mimeType: 'image/webp', qualityArgument: 0.88 }).then(resolve, reject));
    }, options);
    document.body.append(viewer);
    setModelSource(viewer, src);
    const image = await promise;
    // Some browsers expose WebGL2 but cannot create a context; don't cache a blank image.
    if (!(await hasVisiblePixels(image))) throw new Error('Empty model render');
    return image;
  } finally {
    events.abort();
    cancelAnimationFrame(frame);
    // A timed-out model-viewer load can still complete asynchronously. Its events
    // must not be reused for the next job.
    if (timeout.aborted) renderer = undefined;
    setModelSource(viewer, null);
    try {
      await viewer.updateComplete;
    } finally {
      viewer.remove();
      URL.revokeObjectURL(src);
    }
  }
}
