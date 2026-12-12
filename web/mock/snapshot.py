import hashlib
import json
import os
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import unquote

import snapshot_config as preset_data
from demo_art import MAP, MARKUP
from snapshot_media import capture_media_refs, cleanup_metadata, retain_blob, retain_media, within

root, here = (Path(arg).resolve() for arg in sys.argv[1:])
staging = TemporaryDirectory(prefix='repograph-previews-')
media = Path(staging.name) / 'assets-local'
config = preset_data.project_config
env = {**os.environ, 'GIT_OPTIONAL_LOCKS': '0', 'GIT_NO_LAZY_FETCH': '1'}


def git(*args):
    return subprocess.check_output(['git', '-C', str(root), *args], env=env)


def date(value, timespec='seconds'):
    return value.astimezone(timezone.utc).isoformat(timespec=timespec).replace('+00:00', 'Z')


extensions = {
    'image': 'png jpg jpeg webp gif bmp tga svg avif', 'model': 'glb gltf fbx obj blend',
    'video': 'mp4 webm mov m4v', 'audio': 'wav mp3 ogg flac m4a', 'doc': 'md markdown',
    'code': 'ts tsx js jsx mjs cjs mts gd rs py cs html css scss sh',
    'data': 'json toml yaml yml csv tscn tres cfg txt po', 'other': '',
}
kinds = {ext: kind for kind, values in extensions.items() for ext in values.split()}
by_prefix = sorted(((p, key) for key, info in config['zones'].items() for p in info['paths']), key=lambda v: -len(v[0]))
tracked = set(os.fsdecode(git('ls-files', '-z', '--cached')).split('\0'))
ignored = set(os.fsdecode(git('ls-files', '-z', '--others', '--ignored', '--exclude-standard')).split('\0'))
counts = defaultdict(Counter)
sizes = Counter()
all_files = {}
for folder, dirs, files in os.walk(root):
    dirs[:] = sorted(d for d in dirs if d not in config['scan']['exclude'])
    prefix = Path(folder).relative_to(root)
    for name in sorted(files):
        full = Path(folder, name)
        if full.is_symlink() or not full.is_file():
            continue
        path = (prefix / name).as_posix()
        if any(p in config['scan']['exclude'] for p in (prefix / name).parts):
            continue
        stat = full.stat()
        mtime_ms = stat.st_mtime_ns // 1_000_000
        ext = full.suffix.lower()[1:]
        kind = kinds.get(ext, 'other')
        zone = next((key for p, key in by_prefix if within(path, p)), None)
        info = config['zones'].get(zone, {})
        noise = (info.get('role') == 'ephemeral' or info.get('agent_policy') == 'ignore_by_default'
                 or any(p in config['scan']['noise_dirs'] for p in prefix.parts)
                 or f'*.{ext}' in config['scan']['noise_files'])
        all_files[path] = (dict(name=name, path=path, type='file', size=stat.st_size, files=None, kind=kind,
                                zone=zone, role=info.get('role'), noise=noise, has_children=False,
                                git='tracked' if path in tracked else 'ignored' if path in ignored else 'untracked'),
                           ext, date(datetime.fromtimestamp(mtime_ms / 1000, timezone.utc), 'milliseconds'))
        counts[('zone', zone)][kind] += 1
        sizes[('zone', zone)] += stat.st_size
        for parent in (prefix, *prefix.parents):
            target = '' if parent == Path('.') else parent.as_posix()
            counts[('dir', target)][kind] += 1
            sizes[('dir', target)] += stat.st_size


def dir_node(path):
    zone = next((key for p, key in by_prefix if within(path, p)), None)
    info = config['zones'].get(zone, {})
    return dict(name=posixpath.basename(path), path=path, type='dir', size=sizes['dir', path],
                files=counts['dir', path].total(), kind=None, zone=zone, role=info.get('role'),
                noise=info.get('role') == 'ephemeral' or info.get('agent_policy') == 'ignore_by_default'
                or any(p in config['scan']['noise_dirs'] for p in path.split('/')), git=None, has_children=False)


def kind_counts(count):
    return {kind: count[kind] for kind in extensions}


project = config['project']
text_paths = sorted(path for path, (node, ext, _) in all_files.items()
                    if ext in ('md', 'ts', 'css', 'json', 'toml') or path == '.gitignore')
assets, paging_assets, cleanup_assets = retain_media(root, media, all_files)
cohort = assets + paging_assets + cleanup_assets
inbound = capture_media_refs(root, env, cohort)
fingerprints, sidecars = cleanup_metadata(root, config, all_files, cohort, inbound, preset_data.sidecars)


def media_paths(group):
    paths = {asset['path'] for asset in group}
    return paths | {p for p in sidecars if p.rsplit('.', 1)[0] in paths}


selected = set(text_paths) | media_paths(assets)
types, units, owners = preset_data.capture_units(root, set(text_paths) | media_paths(cohort), all_files)
for asset in cohort:
    asset['unit'] = owners.get(asset['path'])
selected_dirs = {''} | {p for p, _ in by_prefix if ('dir', p) in counts}
for path in selected | selected_dirs.copy():
    selected_dirs.update(p.as_posix() for p in Path(path).parents if p != Path('.'))
for path in {p for p, _ in by_prefix if p in all_files}:
    selected.add(path)
selected_dirs.update(path for kind, path in counts if kind == 'dir' and '/' not in path)


def tree_nodes(files, directories):
    result = {path: all_files[path][0] for path in sorted(files)}
    result.update({path: dir_node(path) for path in sorted(directories)})
    for path in result:
        parent = posixpath.dirname(path)
        if path and parent in result:
            result[parent]['has_children'] = True
    return result


nodes = tree_nodes(selected, selected_dirs)
def extra_nodes(group):
    files = media_paths(group)
    directories = {p.as_posix() for path in files for p in Path(path).parents if p != Path('.')}
    return {path: node for path, node in tree_nodes(files, directories).items()
            if path not in nodes or node['has_children'] and not nodes[path]['has_children']}


def references(path, content):
    inside = None
    for i, line in enumerate(content.splitlines(), 1):
        if line.lstrip().startswith(('```', '~~~')):
            fence = line.lstrip()[:3]
            if inside == fence:
                inside = None
            elif inside is None:
                inside = fence
            continue
        if inside:
            continue
        patterns = [r'(!?)\[[^\]\n]+\]\(([^\s)]+)\)', r'`((?:\.?\.?/)?[^`\s]+)`',
                    r'''\b(?:import\s*|from\s+)["'](\.{1,2}/[^"']+)["']''']
        for pattern_id, pattern in enumerate(patterns):
            for match in re.finditer(pattern, line):
                raw = match[2] if pattern_id == 0 else match[1]
                kind = ('md_image' if match[1] else 'md_link') if pattern_id == 0 else ('mention' if pattern_id == 1 else 'import')
                if kind == 'mention' and '/' not in raw and Path(raw).suffix[1:] not in kinds:
                    continue
                uri, _, anchor = raw.partition('#')
                uri = uri.partition('?')[0]
                target = None
                if re.match(r'^[\w+.-]+:', uri):
                    target_type = 'external'
                else:
                    uri = unquote(uri)
                    options = [path] if not uri else [posixpath.normpath(posixpath.join(posixpath.dirname(path), uri))]
                    if uri.startswith('/'):
                        options = [posixpath.normpath(uri).lstrip('/')]
                    elif kind == 'mention':
                        options.append(posixpath.normpath(uri))
                    if kind == 'import':
                        options.extend(options[0] + '.' + ext for ext in ('ts', 'tsx', 'js', 'jsx', 'mjs', 'json'))
                    target = next((p for p in options if p in all_files or ('dir', p) in counts), options[0])
                    target_type = 'file' if target in all_files else 'dir' if ('dir', target) in counts else 'missing'
                    if kind == 'mention' and target_type == 'missing' and not (
                        (uri.endswith('/') or Path(uri).suffix[1:] in kinds)
                        and (uri.startswith('.') or uri.split('/')[0] in nodes)
                    ):
                        continue
                yield dict(from_=path, line=i, col=len(line[:match.start(2 if pattern_id == 0 else 1)].encode('utf-16-le'))//2 + 1,
                           raw=raw, kind=kind, target=target, anchor=anchor or None, target_type=target_type,
                           broken=target_type == 'missing')


def document_excerpt(content):
    content = re.sub(r'\A\ufeff?(---|\+\+\+)[ \t]*\r?\n.*?^\1[ \t]*\r?$', '', content, count=1, flags=re.M | re.S)
    for line in content.splitlines():
        line = line.strip()
        if line.startswith('#') or not any(c.isalnum() for c in line):
            continue
        line = re.sub(r'\[([^]]+)\]\([^)]+\)', r'\1', line).strip('> -*`_')
        return line[:120] + ('…' if len(line) > 120 else '')
    return ''


texts = dict(sidecars)
refs = []
docs = []
headings = {}
for path in text_paths:
    node, ext, mtime = all_files[path]
    original = (root / path).read_text(encoding='utf-8', errors='replace')
    cap = 24_000
    cut = len(original) > cap
    content = original[:cap].rsplit('\n', 1)[0] + '\n' if cut else original
    language = {'md': 'markdown', 'ts': 'typescript', 'css': 'css', 'toml': 'toml', 'json': 'json'}.get(ext, 'plaintext')
    texts[path] = dict(path=path, content=content, truncated=cut, language=language, size=node['size'])
    links = list(references(path, content))
    for ref in links:
        ref['from'] = ref.pop('from_')
    refs.extend(links)
    if language != 'markdown':
        continue
    fingerprints[path] = hashlib.sha256(content.encode('utf-8')).hexdigest()
    slug_counts = Counter()
    headings[path] = []
    for line_no, line in enumerate(content.splitlines(), 1):
        match = re.match(r'^(#{1,6})\s+(.+?)\s*#*$', line)
        if match:
            text = match[2]
            slug = re.sub(r'[^\w -]', '', text.lower()).replace(' ', '-')
            slug_counts[slug] += 1
            headings[path].append(dict(level=len(match[1]), text=text, slug=f'{slug}-{slug_counts[slug]-1}' if slug_counts[slug]>1 else slug, line=line_no))
    title = next((h['text'] for h in headings[path] if h['level'] == 1), node['name'])
    classification = preset_data.classification('docs', path)
    classification['unit'] = owners.get(path)
    docs.append(dict(path=path, title=title, excerpt=document_excerpt(content), **classification, maturity=None, maturity_source=None, zone=node['zone'], size=node['size'], mtime=mtime,
                     headings=len(headings[path]), outbound=len(links), broken=sum(r['broken'] for r in links)))


key_docs = [dict(path=d['path'], title=d['title'], exists=True, maturity=None, has_newer_version=False, newer_version_missing=False)
            for p in project['key_docs'] for d in docs if d['path'] == p]
zones = [dict(id=key, **{k: v for k, v in zone.items() if k != 'naming_rule'}, inferred=False,
              files=counts['zone', key].total(), bytes=sizes['zone', key], kinds=kind_counts(counts['zone', key]), review_todo=0, recent_files=0)
         for key, zone in config['zones'].items()]
if counts['zone', None]:
    zones.append(dict(id='_unzoned', label='Unzoned', paths=[], role='experiment', agent_policy='read_on_demand',
                      description='', inferred=False, files=counts['zone', None].total(), bytes=sizes['zone', None],
                      kinds=kind_counts(counts['zone', None]), review_todo=0, recent_files=0))

status_map = {'A': 'added', 'M': 'modified', 'D': 'deleted', 'R': 'renamed', 'C': 'copied', 'T': 'typechange'}
commit_ids = git('log', '--format=%H').decode().splitlines()
commits = []
diffs = []
for sha in commit_ids:
    _, short, author, at, subject, body, parents = git('show', '-s', '--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%b%x00%P', sha).decode().rstrip('\n').split('\0')
    parent_ids = parents.split()
    files = []
    entries = iter(git('show', '--name-status', '--format=', '-M', '-z', sha).decode().rstrip('\0').split('\0'))
    for status in entries:
        first = next(entries)
        old_path, path = (first, next(entries)) if status[0] in ('R', 'C') else (None, first)
        paths = [old_path, path] if old_path is not None else [path]
        changes = git('show', '--numstat', '--format=', '-M', sha, '--', *paths).decode().split('\t')
        additions, deletions = (None, None) if changes[0] == '-' else (int(changes[0]), int(changes[1]))
        kind = kinds.get(Path(path).suffix[1:], 'other')
        files.append(dict(path=path, old_path=old_path, status=status_map[status[0]], additions=additions, deletions=deletions,
                          binary=additions is None, kind=kind))
    commits.append(dict(sha=sha, short=short, author=author, date=date(datetime.fromisoformat(at)), subject=subject,
                        body=body.strip(), parents=parent_ids, files=files, files_changed=len(files),
                        insertions=sum(f['additions'] or 0 for f in files), deletions=sum(f['deletions'] or 0 for f in files)))
    for f in files:
        path, old_path = f['path'], f['old_path'] or f['path']
        before = dict(rev=parent_ids[0], path=old_path) if parent_ids and f['status'] != 'added' else None
        after = dict(rev=sha, path=path) if f['status'] != 'deleted' else None
        if f['binary']:
            for side in (before, after):
                if side:
                    retain_blob(media, git, side['rev'], side['path'], f['kind'])
        patch = '' if f['binary'] else git('show', '--format=', '-M', sha, '--', *dict.fromkeys([old_path, path])).decode(errors='replace')
        diffs.append(dict(path=path, rev=sha, kind=f['kind'], binary=f['binary'], before=before, after=after,
                          diff=patch[:7000], truncated=len(patch)>7000))

retain_blob(media, git, commits[0]['sha'], MAP, 'image')
worktree_diff = dict(path=MAP, rev='WORKTREE', kind='image', binary=True,
                     before=dict(rev='HEAD', path=MAP), after=dict(rev='WORKTREE', path=MAP),
                     diff='', truncated=False)

base = dict(project={**project, 'key_docs': key_docs}, totals=dict(files=counts['dir', ''].total(), bytes=sizes['dir', ''],
             kinds=kind_counts(counts['dir', ''])), zones=zones)

def ts_json(value):
    if isinstance(value, list):
        return '[\n' + ''.join('  ' + json.dumps(item, ensure_ascii=False, separators=(',', ':')) + ',\n' for item in value) + ']'
    if isinstance(value, dict):
        return '{\n' + ''.join('  ' + json.dumps(key, ensure_ascii=False) + ': ' + json.dumps(item, ensure_ascii=False, separators=(',', ':')) + ',\n' for key, item in value.items()) + '}'
    return json.dumps(value, ensure_ascii=False)


def write_module(name, types, *exports):
    output = f"import type {{ {types} }} from '@contract';\n\n"
    output += '\n'.join(f'export const {key}: {t} = {ts_json(v)} satisfies {t};\n' for key, v, t in exports)
    if output.count('\n') > 300:
        raise ValueError(f'Split snapshot/{name}.ts before adding more records')
    (here / 'snapshot' / f'{name}.ts').write_text(output, encoding='utf-8')


size = sum(f.stat().st_size for f in media.rglob('*') if f.is_file())
if size >= 3_000_000:
    raise SystemExit(f'Mock media must be smaller than 3 MB: {size} bytes')
(here / 'snapshot').mkdir(exist_ok=True)
write_module('project', 'Overview, ZoneSummary', ('base', base, "Pick<Overview, 'project' | 'totals'> & { zones: Omit<ZoneSummary, 'cover'>[] }"))
node_type = "Pick<TaxNode, 'id' | 'label' | 'note'>[]"
limit = preset_data.taxonomy.get('max_leaf')
write_module('taxonomy', 'TaxNode, Taxonomy, Meta',
             ('assetNodes', preset_data.nodes['assets'], node_type), ('docNodes', preset_data.nodes['docs'], node_type),
             ('settings', dict(tags=[dict(**tag, count=0) for tag in preset_data.tags], max_leaf=limit,
                               guide=bool(preset_data.taxonomy.get('guide') and (root / preset_data.taxonomy['guide']).is_file())),
              "Pick<Taxonomy, 'tags' | 'max_leaf' | 'guide'>"),
             ('configuredMeta', preset_data.meta, "Pick<Meta, 'packs' | 'review_fields' | 'reference_patterns'>"),
             ('sidecarTemplates', preset_data.sidecars, 'string[]'))
write_module('units', 'UnitType, UnitSummary', ('unitTypes', types, 'UnitType[]'),
             ('unitSeeds', units, "(Pick<UnitSummary, 'type' | 'id' | 'title' | 'status' | 'status_label' | 'group'> & { manifest: string; members: { path: string; mtime: string }[] })[]"))
asset_snapshot_type = "Omit<AssetItem, 'set'>[]"
write_module('files', 'AssetItem, TreeNode', ('assets', assets, asset_snapshot_type), ('nodes', nodes, 'Record<string, TreeNode>'))
write_module('paging', 'AssetItem, TreeNode', ('pagingAssets', paging_assets, asset_snapshot_type),
             ('pagingNodes', extra_nodes(paging_assets), 'Record<string, TreeNode>'))
write_module('cleanup', 'AssetItem, TreeNode', ('cleanupAssets', cleanup_assets, asset_snapshot_type),
             ('cleanupNodes', extra_nodes(cleanup_assets), 'Record<string, TreeNode>'),
             ('fingerprints', fingerprints, 'Record<string, string>'))
write_module('mediaRefs', 'Ref', ('mediaRefs', inbound, 'Record<string, Ref[]>'))
write_module('refs', 'Ref', ('refs', refs, 'Ref[]'))
write_module('documents', 'DocSummary, Heading, TextFile', ('docs', docs, 'DocSummary[]'),
             ('headings', headings, 'Record<string, Heading[]>'), ('texts', texts, 'Record<string, TextFile>'))
write_module('git', 'CommitDetail, FileDiff', ('commits', commits, 'CommitDetail[]'), ('diffs', diffs, 'FileDiff[]'),
             ('worktreeDiff', worktree_diff, 'FileDiff'), ('worktreePreview', MARKUP, 'string'))

hygiene = json.loads(preset_data.repograph('hygiene', root, '--json', '--top', '24', '--lang', 'en', env=env))
(here / 'hygiene.json').write_text(json.dumps(hygiene, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
target = here / 'media' / 'assets-local'
target.parent.mkdir(exist_ok=True)
if target.exists():
    shutil.rmtree(target)
shutil.move(media, target)
print(f'{len(assets)} curated assets + {len(paging_assets)} paging + {len(cleanup_assets)} cleanup previews; {size:,} bytes; '
      f'{len(refs)} source references from {len(text_paths)} files.')
