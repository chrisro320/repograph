import { t } from '../../i18n';
type PlannedPath = { path: string; error?: never } | { path?: never; error: string };

const slashes = (value: string) => {
  const path = value.trim().replaceAll('\\', '/');
  const prefix = path.startsWith('//') ? '//' : path.startsWith('/') ? '/' : '';
  return prefix + path.slice(prefix.length).replace(/\/+/g, '/');
};

export function plannedPath(value: string, repoRoot?: string): PlannedPath {
  let path = slashes(value).replace(/^(?:\.\/)+/, '');
  if (!path || path === '.') return { error: t.assets.planning.enterThePlannedLocation };
  if (path.includes('\0')) return { error: t.assets.planning.theLocationContainsInvalidCharacters };
  if (/(?:^|\/)\.\.(?:\/|$)/.test(path)) return { error: t.assets.planning.theLocationCannotUseToGoUpALevel };
  if (path.endsWith('/') || path.endsWith('/.')) return { error: t.assets.planning.addAFileNameAfterTheFolder };
  path = path.replace(/\/(?:\.\/)+/g, '/');
  const rootPath = slashes(repoRoot ?? '');
  const [pathKind, rootKind] = [path, rootPath].map(item => item.startsWith('//') ? 'network' : /^[a-z]:\//i.test(item) ? 'drive' : item.startsWith('/') ? 'posix' : 'relative');
  let kind = pathKind;
  if (kind === 'network' && rootKind === 'posix') {
    path = path.replace(/^\/+/, '/');
    kind = 'posix';
  }
  if (kind !== 'relative') {
    const root = rootPath.replace(/\/(?:\.\/)+/g, '/').replace(/\/+$/, '');
    const prefix = `${root}/`;
    const comparablePath = kind === 'posix' ? path : path.toLowerCase();
    const comparablePrefix = kind === 'posix' ? prefix : prefix.toLowerCase();
    if (kind === rootKind && comparablePath === comparablePrefix.slice(0, -1)) return { error: t.assets.planning.addAFileNameAfterTheFolder };
    if (kind !== rootKind || !comparablePath.startsWith(comparablePrefix)) {
      return { error: t.assets.planning.enterALocationInsideTheProjectNotAFullDiskPath };
    }
    path = path.slice(prefix.length);
    if (!path) return { error: t.assets.planning.addAFileNameAfterTheFolder };
  }
  return { path };
}
