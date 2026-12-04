import { lazy } from 'react';
import type { ComponentType } from 'react';
import { Activity, ArchiveRestore, BookOpen, Folders, FolderTree, GitCommitHorizontal, Images, Inbox, Library, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Meta, UnitType } from '@contract';
import type { View } from '../routes';

interface ScreenProps { params: URLSearchParams; meta: Meta; index: string; directoryOpen: boolean }
interface Section { ordinal: string; label: string; icon: LucideIcon; screen: ComponentType<ScreenProps> }

// Composition belongs here: the gallery accepts a drawer, but never imports the review feature.
const Gallery = lazy(async () => {
  const [{ Assets }, { ReviewDrawer }] = await Promise.all([import('../features/assets/Assets'), import('../features/review/ReviewDrawer')]);
  return { default: ({ params, meta, directoryOpen }: ScreenProps) => <Assets params={params} meta={meta} directoryOpen={directoryOpen} review={ReviewDrawer} /> };
});
export const sections = {
  overview: { ordinal: '01', label: '專案總覽', icon: Library, screen: lazy(() => import('../features/overview/Overview')) },
  tree: { ordinal: '02', label: '語意樹', icon: FolderTree, screen: lazy(() => import('../features/tree/Tree')) },
  assets: { ordinal: '03', label: '資產畫廊', icon: Images, screen: Gallery },
  docs: { ordinal: '04', label: '文件閱覽', icon: BookOpen, screen: lazy(() => import('../features/docs/Docs')) },
  git: { ordinal: '05', label: 'Git 變更', icon: GitCommitHorizontal, screen: lazy(() => import('../features/git/Git')) },
  hygiene: { ordinal: '06', label: '健檢雷達', icon: Activity, screen: lazy(() => import('../features/hygiene/Hygiene')) },
  cleanup: { ordinal: '07', label: '清理與回收', icon: ArchiveRestore, screen: lazy(() => import('../features/cleanup/Cleanup')) },
  units: { ordinal: '08', label: '專案單元', icon: Folders, screen: lazy(() => import('../features/units/Units')) },
  inbox: { ordinal: '收件', label: '待處理收件匣', icon: Inbox, screen: lazy(() => import('../features/assets/Inbox')) },
  // Like the other route-selected screens, keep settings and its platform client off the initial render path.
  settings: { ordinal: '設定', label: '設定', icon: Settings, screen: lazy(async () => ({ default: (await import('../features/settings/Settings')).SettingsScreen })) },
} satisfies Record<View, Section>;

interface NavEntry { view: View; type?: string; section: Section }
const primary: NavEntry[] = (['overview', 'assets', 'docs'] as const).map(view => ({ view, section: sections[view] }));
const tools: NavEntry[] = (['tree', 'git', 'hygiene', 'cleanup'] as const).map(view => ({ view, section: sections[view] }));

export function navigation(types: UnitType[]) {
  const maintenance: NavEntry[] = types.length ? [...tools, ...types.map((type, i) => ({
    view: 'units' as const, type: type.id,
    section: { ...sections.units, label: type.label, ordinal: String(Number(sections.units.ordinal) + i).padStart(2, '0') },
  }))] : tools;
  return { primary, maintenance };
}
