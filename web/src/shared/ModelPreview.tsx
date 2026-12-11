import { t } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createModelViewer, localModelUrl, setModelSource } from './modelViewer';

export default function ModelPreview({ src, poster }: { src: string; poster?: ReactNode }) {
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
    viewer.alt = t.shared.modelPreview.interactiveModel;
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
    {state === 'loading' && (poster ? <div className="model-poster">{poster}</div> : <p className="model-message" role="status">{t.shared.modelPreview.loadingModel}</p>)}
    {state === 'error' && <p className="model-message" role="alert">{t.shared.modelPreview.modelFailed}</p>}
    {state === 'ready' && <p className="model-legend">{t.shared.modelPreview.modelControls}</p>}
  </div>;
}
