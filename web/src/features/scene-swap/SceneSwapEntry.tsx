import { useState } from 'react';
import { Play } from 'lucide-react';
import type { PreviewerDescription } from '@contract';
import { usePreviewStatus } from '../../api/hooks';
import { Button } from '../../design/ui';
import { SceneSwapDialog } from './SceneSwapDialog';
import { matchingPreviewer } from './sceneSwapState';
import './sceneSwap.css';

export function SceneSwapEntry({ path, image, mtime, prominent }: { path: string; image: boolean; mtime?: string; prominent?: boolean }) {
  const { status } = usePreviewStatus();
  const previewer = matchingPreviewer(path, status);
  const [opening, setOpening] = useState<PreviewerDescription | null>(null);
  return <>
    {previewer?.description && <Button className={prominent ? 'scene-swap-entry primary' : 'scene-swap-entry'} onClick={() => setOpening(previewer.description)}>
      <Play size={15} aria-hidden="true" />在遊戲裡試看
    </Button>}
    {opening && <SceneSwapDialog path={path} image={image} mtime={mtime} description={opening} readOnly={status?.read_only ?? false}
      onClose={() => setOpening(null)} />}
  </>;
}
