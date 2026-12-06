import { useState } from 'react';
import { Play } from 'lucide-react';
import type { PreviewTarget } from '../../api';
import { useMeta } from '../../api/hooks';
import { Button } from '../../design/ui';
import { SceneSwapDialog } from './SceneSwapDialog';
import './sceneSwap.css';

export function SceneSwapEntry({ target, image, mtime, prominent }: { target: PreviewTarget; image: boolean; mtime?: string; prominent?: boolean }) {
  const { meta } = useMeta();
  const [opening, setOpening] = useState<PreviewTarget | null>(null);
  return <>
    <Button className={prominent ? 'scene-swap-entry primary' : 'scene-swap-entry'} onClick={() => setOpening(target)}>
      <Play size={15} aria-hidden="true" />在遊戲裡試看
    </Button>
    {opening && <SceneSwapDialog previewTarget={opening} image={image} mtime={mtime} readOnly={meta?.read_only ?? false}
      onClose={() => setOpening(null)} />}
  </>;
}
