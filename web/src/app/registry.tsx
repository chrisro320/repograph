import { lazy } from 'react';
import type { ComponentType } from 'react';
import { Activity, ArchiveRestore, BookOpen, Folders, FolderTree, GitCommitHorizontal, Images, Inbox, Library, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Meta, UnitType } from '@contract';
import type { View } from '../routes';

export interface ScreenProps { params: URLSearchParams; hash: string; requestedHash: string; meta: Meta; directoryOpen: boolean }
interface Section { label: string; icon: LucideIcon; screen?: ComponentType<ScreenProps> }
interface PreparableScreen {
  screen: ComponentType<ScreenProps>;
  prepare: (params: URLSearchParams, repoRoot: string, signal: AbortSignal) => Promise<void>;
}

function screenLoader(load: () => Promise<PreparableScreen>) {
  let pending: Promise<PreparableScreen> | undefined;
  return () => pending ??= load().catch(error => { pending = undefined; throw error; });
}

export const preparableScreens = {
  overview: screenLoader(async () => {
    const { default: screen, prepareOverview } = await import('../features/overview/Overview');
    return { screen, prepare: (_params, repoRoot, signal) => prepareOverview(repoRoot, signal) };
  }),
  assets: screenLoader(async () => {
    const [{ Assets }, { ReviewDrawer }, { prepareGallery }] = await Promise.all([
      import('../features/assets/Assets'), import('../features/review/ReviewDrawer'), import('../features/assets/galleryPreparation'),
    ]);
    return { screen: Gallery, prepare: (params, repoRoot, signal) => prepareGallery(params, repoRoot, signal) };

    function Gallery(props: ScreenProps) {
      return <Assets {...props} review={ReviewDrawer} />;
    }
  }),
} satisfies Record<string, () => Promise<PreparableScreen>>;

export type PreparableView = keyof typeof preparableScreens;
export const sections = {
  overview: { label: '專案總覽', icon: Library },
  tree: { label: '專案結構', icon: FolderTree, screen: lazy(() => import('../features/tree/Tree')) },
  assets: { label: '資產畫廊', icon: Images },
  docs: { label: '文件閱覽', icon: BookOpen, screen: lazy(() => import('../features/docs/Docs')) },
  git: { label: 'Git 變更', icon: GitCommitHorizontal, screen: lazy(() => import('../features/git/Git')) },
  hygiene: { label: '健檢雷達', icon: Activity, screen: lazy(() => import('../features/hygiene/Hygiene')) },
  cleanup: { label: '清理與回收', icon: ArchiveRestore, screen: lazy(() => import('../features/cleanup/Cleanup')) },
  units: { label: '專案單元', icon: Folders, screen: lazy(() => import('../features/units/Units')) },
  inbox: { label: '待處理收件匣', icon: Inbox, screen: lazy(async () => {
    const [{ default: InboxScreen }, { ReviewDrawer }] = await Promise.all([import('../features/assets/Inbox'), import('../features/review/ReviewDrawer')]);
    return { default: InboxWithReview };

    function InboxWithReview(props: ScreenProps) {
      return <InboxScreen {...props} review={ReviewDrawer} />;
    }
  }) },
  settings: { label: '設定', icon: Settings, screen: lazy(async () => ({ default: (await import('../features/settings/Settings')).SettingsScreen })) },
} satisfies Record<View, Section>;

interface NavEntry { view: View; type?: string; section: Section }
const primary: NavEntry[] = (['overview', 'assets', 'docs'] as const).map(view => ({ view, section: sections[view] }));
const tools: NavEntry[] = (['tree', 'git', 'hygiene', 'cleanup'] as const).map(view => ({ view, section: sections[view] }));

export function navigation(types: UnitType[]) {
  const maintenance: NavEntry[] = types.length ? [...tools, ...types.map(type => ({
    view: 'units' as const, type: type.id,
    section: { ...sections.units, label: type.label },
  }))] : tools;
  return { primary, maintenance };
}
