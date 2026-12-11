import type { Messages } from '../../types';

export const design: Messages['design'] = {
  themes: { paper: '暖纸', stone: '深石' },
  skins: { solid: '实色', satin: '缎面', glass: '毛玻璃', smoked: '烟熏玻璃', crystal: '水晶' },
  collapseDirectory: '收起目录树',
  expandDirectory: '展开目录树',
  resizePanel: '调整右侧面板宽度',
  closePanel: '关闭面板',
  volume: '相对最大项目的体积（平方根刻度）',
  resizeHint: (label: string) => `${label}：拖动调整，双击还原`,
};
