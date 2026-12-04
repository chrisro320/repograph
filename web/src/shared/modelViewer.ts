import { ModelViewerElement } from '@google/model-viewer';
import dracoJS from 'three/addons/libs/draco/gltf/draco_decoder.js?url';
import dracoWrapper from 'three/addons/libs/draco/gltf/draco_wasm_wrapper.js?url';
import dracoWasm from 'three/addons/libs/draco/gltf/draco_decoder.wasm?url';
import basisJS from 'three/addons/libs/basis/basis_transcoder.js?url';
import basisWasm from 'three/addons/libs/basis/basis_transcoder.wasm?url';

// mapURLs belongs to the shared loader, not to one <model-viewer>. Only mounted
// previews may supply a model URL. Embedded buffers/textures need data/blob URLs.
const sources = new Map<ModelViewerElement, string>();
const codecPrefix = 'repograph-codec:';
const codecs = new Map([
  [codecPrefix + 'draco_decoder.js', dracoJS], [codecPrefix + 'draco_wasm_wrapper.js', dracoWrapper],
  [codecPrefix + 'draco_decoder.wasm', dracoWasm], [codecPrefix + 'basis_transcoder.js', basisJS],
  [codecPrefix + 'basis_transcoder.wasm', basisWasm],
]);

function localResource(raw: string) {
  const codec = codecs.get(raw);
  if (codec) return codec;
  const url = new URL(raw, document.baseURI);
  if (url.protocol === 'data:' || (url.protocol === 'blob:' && url.origin === window.location.origin)) return url.href;
  for (const src of sources.values()) if (src === url.href) return src;
  throw new Error('不載入模型的外部資源。');
}

export function localModelUrl(src: string) {
  const url = new URL(src, document.baseURI);
  return url.origin === window.location.origin && /^https?:$/.test(url.protocol) ? url.href : null;
}

export function createModelViewer() {
  const viewer = document.createElement('model-viewer');
  // Constructors reset decoder paths, so restore the bundled locations before assigning src.
  ModelViewerElement.dracoDecoderLocation = codecPrefix;
  ModelViewerElement.ktx2TranscoderLocation = codecPrefix;
  ModelViewerElement.mapURLs(localResource);
  viewer.setAttribute('environment-image', 'neutral');
  viewer.loading = 'eager';
  return viewer;
}

export function setModelSource(viewer: ModelViewerElement, src: string | null) {
  if (src) sources.set(viewer, src);
  else sources.delete(viewer);
  viewer.src = src;
}
