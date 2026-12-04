import { useEffect, useRef, useState } from 'react';
import { createModelViewer, localModelUrl, setModelSource } from './modelViewer';

export default function ModelPreview({ src }: { src: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const url = localModelUrl(src);
    if (!url || !window.WebGL2RenderingContext) {
      setState('error');
      return;
    }
    setState('loading');
    const viewer = createModelViewer();
    const loaded = () => setState('ready');
    const failed = () => setState('error');
    viewer.addEventListener('load', loaded);
    viewer.addEventListener('error', failed);
    viewer.className = 'model-canvas';
    viewer.alt = '可互動的 3D 模型';
    viewer.setAttribute('camera-controls', '');
    viewer.setAttribute('interaction-prompt', 'none');
    setModelSource(viewer, url);
    container.append(viewer);
    return () => {
      viewer.removeEventListener('load', loaded);
      viewer.removeEventListener('error', failed);
      setModelSource(viewer, null);
      viewer.remove();
    };
  }, [src]);
  return <div className="model-preview">
    <div className="model-canvas" ref={host} />
    {state !== 'ready' && <p className="model-message" role="status">{state === 'loading' ? '載入 3D 模型…' : '無法顯示模型。請確認 WebGL 可用，且模型不依賴外部檔案。'}</p>}
    {state === 'ready' && <p className="model-legend">拖曳旋轉 · 捲動縮放</p>}
  </div>;
}
