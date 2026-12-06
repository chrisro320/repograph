type PlannedPath = { path: string; error?: never } | { path?: never; error: string };

export function plannedTitleError(title: string) {
  return title.trim() ? undefined : '請填寫需求標題。';
}

export function plannedPath(value: string): PlannedPath {
  const path = value.trim().replaceAll('\\', '/').replace(/\/+/g, '/').replace(/^(?:\.\/)+/, '');
  if (!path || path === '.') return { error: '請填寫預計存放位置。' };
  if (/^(?:\/|[a-z]:\/)/i.test(path)) return { error: '請填專案內的位置，不要填完整磁碟路徑。' };
  if (/(?:^|\/)\.\.(?:\/|$)/.test(path)) return { error: '存放位置不能用「..」回到上一層。' };
  if (path.endsWith('/') || path.endsWith('/.')) return { error: '請在資料夾後加上檔名。' };
  if (path.includes('\0')) return { error: '存放位置含有無法使用的字元。' };
  return { path: path.replace(/\/(?:\.\/)+/g, '/') };
}
