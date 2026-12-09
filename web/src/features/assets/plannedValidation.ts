type PlannedPath = { path: string; error?: never } | { path?: never; error: string };

const slashes = (value: string) => {
  const path = value.trim().replaceAll('\\', '/');
  const prefix = path.startsWith('//') ? '//' : path.startsWith('/') ? '/' : '';
  return prefix + path.slice(prefix.length).replace(/\/+/g, '/');
};

export function plannedPath(value: string, repoRoot?: string): PlannedPath {
  let path = slashes(value).replace(/^(?:\.\/)+/, '');
  if (!path || path === '.') return { error: '請填寫預計存放位置。' };
  if (path.includes('\0')) return { error: '存放位置含有無法使用的字元。' };
  if (/(?:^|\/)\.\.(?:\/|$)/.test(path)) return { error: '存放位置不能用「..」回到上一層。' };
  if (path.endsWith('/') || path.endsWith('/.')) return { error: '請在資料夾後加上檔名。' };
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
    if (kind === rootKind && comparablePath === comparablePrefix.slice(0, -1)) return { error: '請在資料夾後加上檔名。' };
    if (kind !== rootKind || !comparablePath.startsWith(comparablePrefix)) {
      return { error: '請填專案內的位置，不要填完整磁碟路徑。' };
    }
    path = path.slice(prefix.length);
    if (!path) return { error: '請在資料夾後加上檔名。' };
  }
  return { path };
}
