import type { ComponentProps, ComponentType } from 'react';
import { Activity, ArchiveRestore, BookOpen, Folders, FolderTree, GitCommitHorizontal, Images, Inbox, Library, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Meta, UnitType } from '@contract';
import type { PreviewTarget } from '../api';
import type { View } from '../routes';

export interface ScreenProps { params: URLSearchParams; hash: string; requestedHash: string; meta: Meta; directoryOpen: boolean; previewTarget?: PreviewTarget }
interface Section { label: string; icon: LucideIcon }
interface PreparableScreen {
  screen: ComponentType<ScreenProps>;
  prepare: (params: URLSearchParams, repoRoot: string, signal: AbortSignal, detailOnly?: boolean) => Promise<void | PreviewTarget | null>;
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
    const [{ Assets }, { ReviewDrawer }, { prepareGallery }, { SceneSwapEntry }] = await Promise.all([
      import('../features/assets/Assets'), import('../features/review/ReviewDrawer'), import('../features/assets/galleryPreparation'),
      import('../features/scene-swap/SceneSwapEntry'),
    ]);
    return { screen: Gallery, prepare: prepareGallery };

    function Gallery(props: ScreenProps) {
      return <Assets {...props} review={GalleryReview} />;
    }

    function GalleryReview(props: ComponentProps<typeof ReviewDrawer>) {
      return <ReviewDrawer {...props} PreviewAction={SceneSwapEntry} />;
    }
  }),
  tree: screenLoader(async () => {
    const [{ default: Tree }, { prepareTree }, { SceneSwapEntry }] = await Promise.all([
      import('../features/tree/Tree'), import('../features/tree/treePreparation'), import('../features/scene-swap/SceneSwapEntry'),
    ]);
    return { screen: props => <Tree {...props} PreviewAction={SceneSwapEntry} />, prepare: prepareTree };
  }),
  docs: screenLoader(async () => {
    const [{ default: screen }, { prepareDocs }] = await Promise.all([import('../features/docs/Docs'), import('../features/docs/docsPreparation')]);
    return { screen, prepare: prepareDocs };
  }),
  git: screenLoader(async () => {
    const [{ default: screen }, { prepareGit }] = await Promise.all([import('../features/git/Git'), import('../features/git/gitPreparation')]);
    return { screen, prepare: prepareGit };
  }),
  hygiene: screenLoader(async () => {
    const [{ default: screen }, { prepareHygiene }] = await Promise.all([import('../features/hygiene/Hygiene'), import('../features/hygiene/hygienePreparation')]);
    return { screen, prepare: prepareHygiene };
  }),
  cleanup: screenLoader(async () => {
    const [{ default: screen }, { prepareCleanup }] = await Promise.all([import('../features/cleanup/Cleanup'), import('../features/cleanup/cleanupPreparation')]);
    return { screen, prepare: prepareCleanup };
  }),
  units: screenLoader(async () => {
    const [{ default: screen }, { prepareUnits }] = await Promise.all([import('../features/units/Units'), import('../features/units/unitsPreparation')]);
    return { screen, prepare: prepareUnits };
  }),
  inbox: screenLoader(async () => {
    const [{ default: InboxScreen }, { ReviewDrawer }, { prepareInbox }] = await Promise.all([
      import('../features/assets/Inbox'), import('../features/review/ReviewDrawer'), import('../features/assets/inboxPreparation'),
    ]);
    return { screen: InboxWithReview, prepare: prepareInbox };

    function InboxWithReview(props: ScreenProps) {
      return <InboxScreen {...props} review={ReviewDrawer} />;
    }
  }),
  settings: screenLoader(async () => {
    const [{ SettingsScreen }, { prepareSettings }] = await Promise.all([import('../features/settings/Settings'), import('../features/settings/settingsPreparation')]);
    return { screen: SettingsScreen, prepare: prepareSettings };
  }),
} satisfies Record<View, () => Promise<PreparableScreen>>;

export type PreparableView = keyof typeof preparableScreens;
export const sections = {
  overview: { label: '專案總覽', icon: Library },
  tree: { label: '專案結構', icon: FolderTree },
  assets: { label: '資產畫廊', icon: Images },
  docs: { label: '文件閱覽', icon: BookOpen },
  git: { label: 'Git 變更', icon: GitCommitHorizontal },
  hygiene: { label: '健檢雷達', icon: Activity },
  cleanup: { label: '清理與回收', icon: ArchiveRestore },
  units: { label: '專案單元', icon: Folders },
  inbox: { label: '待處理收件匣', icon: Inbox },
  settings: { label: '設定', icon: Settings },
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
