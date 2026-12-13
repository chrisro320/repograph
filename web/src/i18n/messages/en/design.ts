import type { Messages } from '../../types';

export const design: Messages['design'] = {
  themes: { paper: 'Paper', stone: 'Stone' },
  skins: { solid: 'Solid', satin: 'Satin', glass: 'Frosted', smoked: 'Smoked glass', crystal: 'Crystal' },
  collapseDirectory: 'Collapse directory tree',
  expandDirectory: 'Expand directory tree',
  resizePanel: 'Resize right panel',
  closePanel: 'Close panel',
  resizeHint: (label: string) => `${label}: drag to resize, double-click to reset`,
};
