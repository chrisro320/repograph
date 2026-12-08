import type { AssetItem, FolderSetPreview, SetDetail, SetRole } from '@contract';
import { kinds } from './format';
import { distinctTails } from './nameTails';

export function indexRoles(definitions: readonly { id: SetRole; label: string }[] | undefined) {
  return new Map(definitions?.map(({ id, label }) => [id, label]));
}

type Member = SetDetail['items'][number];
export function membersByRole<T extends Pick<Member, 'role'>>(items: readonly T[], labels: ReadonlyMap<SetRole, string>) {
  const groups = new Map<SetRole, T[]>();
  for (const item of items) {
    const previous = groups.get(item.role);
    if (previous) previous.push(item);
    else groups.set(item.role, [item]);
  }
  const ordered: { role: SetRole; members: T[] }[] = [];
  for (const role of labels.keys()) {
    const members = groups.get(role);
    if (members) { ordered.push({ role, members }); groups.delete(role); }
  }
  for (const [role, members] of groups) ordered.push({ role, members });
  return ordered;
}

export function initialFolderSetSelection(
  preview: Pick<FolderSetPreview, 'subject_folder'> & { items: readonly Pick<AssetItem, 'path'>[] },
  selectedPaths: readonly string[],
): Set<string> {
  if (preview.subject_folder) {
    return new Set(preview.items.map(item => item.path));
  }
  const seeded = new Set(selectedPaths);
  return new Set(preview.items.map(item => item.path).filter(path => seeded.has(path)));
}
type NamedMember = Pick<AssetItem, 'path' | 'name' | 'kind' | 'ext'> & { role?: SetRole; set?: Pick<NonNullable<AssetItem['set']>, 'role'> | null };

export function memberCaptions(items: readonly NamedMember[], labels: ReadonlyMap<SetRole, string>): Map<string, string> {
  const groups = new Map<string, NamedMember[]>();
  for (const item of items) {
    const role = item.role ?? item.set?.role;
    const name = role ? labels.get(role) ?? role : kinds[item.kind];
    const label = item.kind === 'model' ? `${name} ${item.ext.toUpperCase()}` : name;
    const group = groups.get(label);
    if (group) group.push(item); else groups.set(label, [item]);
  }
  const captions = new Map<string, string>();
  for (const [label, group] of groups) {
    if (group.length === 1 && group[0].kind === 'model') { captions.set(group[0].path, label); continue; }
    const words = group.map(item => item.name.replace(/\.[^.]+$/, '').split(/[\s._-]+/u).filter(Boolean));
    let shared = 0;
    while (words.every(name => name.length > shared + 1 && name[shared] === words[0][shared])) shared++;
    const variants = words.map(name => name.slice(shared));
    const stems = variants.map(parts => parts.join('_'));
    const seen = new Set<string>(), repeated = new Set<string>();
    for (const stem of stems) { if (seen.has(stem)) repeated.add(stem); else seen.add(stem); }
    const tails = distinctTails(variants.map((parts, i) => repeated.has(stems[i]) ? [...parts, group[i].ext.toUpperCase()] : parts), '_');
    const used = new Set<string>();
    group.forEach((item, i) => {
      const tail = tails[i];
      captions.set(item.path, `${label} ${tail}${used.has(tail) ? ` · ${i + 1}` : ''}`.trimEnd());
      used.add(tail);
    });
  }
  return captions;
}
