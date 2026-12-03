import { useEffect, useRef, useState } from 'react';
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

export default function ModelPreview({ src }: { src: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const url = new URL(src, document.baseURI);
    if (url.origin !== window.location.origin || !/^https?:$/.test(url.protocol) || !window.WebGL2RenderingContext) {
      setState('error');
      return;
    }
    setState('loading');
    const viewer = document.createElement('model-viewer');
    // Constructors reset the decoder paths. Configure the local packaged codecs
    // after construction but before assigning src. No CDN (including for Draco / KTX2).
    ModelViewerElement.dracoDecoderLocation = codecPrefix;
    ModelViewerElement.ktx2TranscoderLocation = codecPrefix;
    ModelViewerElement.mapURLs(localResource);
    sources.set(viewer, url.href);
    const loaded = () => setState('ready');
    const failed = () => setState('error');
    viewer.addEventListener('load', loaded);
    viewer.addEventListener('error', failed);
    viewer.className = 'model-canvas';
    viewer.alt = '可互動的 3D 模型';
    viewer.setAttribute('camera-controls', '');
    viewer.setAttribute('interaction-prompt', 'none');
    viewer.setAttribute('environment-image', 'neutral');
    viewer.loading = 'eager';
    viewer.src = url.href;
    container.append(viewer);
    return () => {
      viewer.removeEventListener('load', loaded);
      viewer.removeEventListener('error', failed);
      viewer.remove();
      sources.delete(viewer);
    };
  }, [src]);
  return <div className="model-preview">
    <div className="model-canvas" ref={host} />
    {state !== 'ready' && <p className="model-message" role="status">{state === 'loading' ? '載入 3D 模型…' : '無法顯示模型。請確認 WebGL 可用，且模型不依賴外部檔案。'}</p>}
    {state === 'ready' && <p className="model-legend">拖曳旋轉 · 捲動縮放</p>}
  </div>;
}
