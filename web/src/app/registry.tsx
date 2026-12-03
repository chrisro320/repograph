import { lazy } from 'react';
import type { ComponentType } from 'react';
import { Activity, ArchiveRestore, BookOpen, FolderTree, GitCommitHorizontal, Images, Library } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Meta } from '@contract';
import type { View } from '../routes';

interface ScreenProps { params: URLSearchParams; meta: Meta }
interface Section { ordinal: string; label: string; icon: LucideIcon; screen: ComponentType<ScreenProps> }

// Composition belongs here: the gallery accepts a drawer, but never imports the review feature.
const Gallery = lazy(async () => {
  const [{ Assets }, { ReviewDrawer }] = await Promise.all([import('../features/assets/Assets'), import('../features/review/ReviewDrawer')]);
  return { default: ({ params, meta }: ScreenProps) => <Assets params={params} meta={meta} review={ReviewDrawer} /> };
});
export const sections = {
  overview: { ordinal: '01', label: '專案總覽', icon: Library, screen: lazy(() => import('../features/overview/Overview')) },
  tree: { ordinal: '02', label: '語意樹', icon: FolderTree, screen: lazy(() => import('../features/tree/Tree')) },
  assets: { ordinal: '03', label: '資產畫廊', icon: Images, screen: Gallery },
  docs: { ordinal: '04', label: '文件閱覽', icon: BookOpen, screen: lazy(() => import('../features/docs/Docs')) },
  git: { ordinal: '05', label: 'Git 變更', icon: GitCommitHorizontal, screen: lazy(() => import('../features/git/Git')) },
  hygiene: { ordinal: '06', label: '健檢雷達', icon: Activity, screen: lazy(() => import('../features/hygiene/Hygiene')) },
  cleanup: { ordinal: '07', label: '清理與回收', icon: ArchiveRestore, screen: lazy(() => import('../features/cleanup/Cleanup')) },
} satisfies Record<View, Section>;

export const navigation = Object.entries(sections) as [View, Section][];
export const sectionFor = (view: View): Section => sections[view];
