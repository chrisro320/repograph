import { useEffect, useRef } from 'react';
import type { FolderListing, Meta, ProjectList, ProjectOpened } from '@contract';
import { projects } from '../api';
import { href } from '../routes';

interface DesktopProjects {
  list(): Promise<ProjectList>;
  open(id: string): Promise<void>;
  remove(id: string): Promise<ProjectList>;
  restore(id: string): Promise<ProjectList>;
  addFolder(): Promise<void>;
  setReadOnly(readOnly: boolean): Promise<void>;
  openLauncher(): Promise<void>;
  openInBrowser(): Promise<void>;
}

declare global { interface Window { repographProjects?: DesktopProjects } }

export interface ProjectHost {
  desktop: boolean;
  list(signal?: AbortSignal): Promise<ProjectList>;
  open(id: string, signal?: AbortSignal): Promise<void>;
  setReadOnly(readOnly: boolean, signal?: AbortSignal): Promise<void>;
  remove(id: string): Promise<ProjectList>;
  restore(id: string): Promise<ProjectList>;
  browse?: (path: string | null, signal?: AbortSignal) => Promise<FolderListing>;
  openFolder?: (root: string, signal?: AbortSignal) => Promise<void>;
  pickFolder?: () => Promise<void>;
  openLauncher?: () => Promise<void>;
  openInBrowser?: () => Promise<void>;
}

function arrive(opened: ProjectOpened) {
  if (!opened.changed) return;
  window.history.replaceState(window.history.state, '', opened.hash ?? href('overview'));
  window.location.reload();
}

const webHost: ProjectHost = {
  desktop: false,
  list: signal => projects.list(signal),
  open: async (id, signal) => arrive(await projects.open(id, signal)),
  setReadOnly: async (readOnly, signal) => arrive(await projects.setReadOnly(readOnly, signal)),
  remove: id => projects.remove(id),
  restore: id => projects.restore(id),
  browse: (path, signal) => projects.browse(path, signal),
  openFolder: async (root, signal) => arrive(await projects.openFolder(root, signal)),
};

function desktopHost(bridge: DesktopProjects): ProjectHost {
  return {
    desktop: true,
    list: () => bridge.list(),
    open: id => bridge.open(id),
    setReadOnly: readOnly => bridge.setReadOnly(readOnly),
    remove: id => bridge.remove(id),
    restore: id => bridge.restore(id),
    pickFolder: () => bridge.addFolder(),
    openLauncher: () => bridge.openLauncher(),
    openInBrowser: () => bridge.openInBrowser(),
  };
}

const bridge = typeof window === 'undefined' ? undefined : window.repographProjects;
const desktop = bridge ? desktopHost(bridge) : null;

export function projectHost(switchable: boolean): ProjectHost | null {
  return desktop ?? (switchable ? webHost : null);
}

export function useFollowProject(meta: Meta | null) {
  const first = useRef<string | null>(null);
  const session = meta?.project_session ?? null;
  useEffect(() => {
    if (!session) return;
    first.current ??= session;
    if (session !== first.current) window.location.reload();
  }, [session]);
}
