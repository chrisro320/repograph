import os
from fnmatch import fnmatchcase
from pathlib import Path
import shutil
import subprocess
import re
import tomllib

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PRESET = REPO / 'examples/demo-project/repograph.toml'
REPOGRAPH = os.environ.get('REPOGRAPH_BIN') or next((str(candidate) for candidate in
    [REPO / 'target/debug/repograph', REPO / 'target/release/repograph'] if candidate.is_file()), None) or shutil.which('repograph')


def repograph(*args, env):
    if not REPOGRAPH:
        raise SystemExit('Build the Repograph CLI or set REPOGRAPH_BIN before regenerating the demo snapshot.')
    return subprocess.check_output([REPOGRAPH, *args], env=env)


def load(path):
    return tomllib.loads(path.read_text(encoding='utf-8'))


project_config = load(PRESET)
packs = [load(REPO / 'packs' / f'{name}.toml') for name in project_config['use']]
layers = [*packs, project_config]


def rows(section, key):
    return [row for layer in layers for row in layer.get(section, {}).get(key, [])]


def by_id(rows):
    return list({row['id']: row for row in rows}.values())


taxonomy = project_config['taxonomy']
nodes = {scope: [{'note': '', **row} for row in by_id(rows('taxonomy', scope))] for scope in ('assets', 'docs')}
rules = sorted(rows('taxonomy', 'rules'), key=lambda row: -len(row['glob'].encode()))
tags = by_id(rows('taxonomy', 'tags'))
sidecars = list(dict.fromkeys(t for layer in [project_config, *packs] for t in layer.get('cleanup', {}).get('sidecars', [])))
unit_types = by_id([t for layer in layers for t in layer.get('units', [])])


def english(value):
    return value['en'] if isinstance(value, dict) else value


meta = dict(packs=[dict(name=pack['name'], label=english(pack['label']), description=english(pack['description']),
                        recommended_plugins=pack.get('recommended_plugins', [])) for pack in (doc['pack'] for doc in packs)],
            review_fields=[{'protects': False, 'protect_label': row['label'], **row} for row in by_id(rows('review', 'fields'))],
            reference_patterns=[{'id': p['id'], 'label': p['label']} for p in by_id(rows('references', 'patterns'))])


def alternatives(pattern):
    braces = re.search(r'\{([^{}]+)\}', pattern)
    if not braces:
        yield pattern
    else:
        for option in braces[1].split(','):
            yield from alternatives(pattern[:braces.start()] + option + pattern[braces.end():])


def classification(scope, path):
    category = next((r['category'] for r in rules if r['scope'] == scope and any(fnmatchcase(path, g) for g in alternatives(r['glob']))), None)
    return dict(category=category, category_source='rule' if category is not None else None, category_unknown=False, suggestion=None, unit=None)


def manifest_value(text, selector):
    if selector == 'h1':
        heading = re.search(r'^#\s+(.+)$', text, re.MULTILINE)
        return heading[1].strip() if heading else None
    if selector and selector.startswith('frontmatter:') and text.startswith('---\n'):
        header = text.split('\n---', 1)[0]
        value = re.search(r'^' + re.escape(selector[12:]) + r':[ \t]*(.+)$', header, re.MULTILINE)
        return value[1].strip().strip('\"\'') if value else None


def capture_units(root, selected, all_files):
    units, types = [], []
    for type_ in unit_types:
        groups = type_.get('groups', [])
        display = [*sorted(groups, key=lambda g: not bool(g.get('status'))), {'id': 'other', 'label': '其他'}]
        types.append(dict(id=type_['id'], label=type_['label'], groups=[dict(id=g['id'], label=g['label'], units=[]) for g in display]))
        directories = sorted({p for pattern in type_['roots'] for p in root.glob(pattern) if p.is_dir()})
        for directory in directories:
            id_ = directory.relative_to(root).as_posix()
            manifest = f"{id_}/{type_['manifest']}"
            if manifest not in selected:
                continue
            text = (root / manifest).read_text(encoding='utf-8')
            status = manifest_value(text, type_.get('status'))
            group = next((g for g in groups if 'under' in g and (id_ == g['under'] or id_.startswith(g['under'] + '/'))), None)
            group = group or next((g for g in groups if status in g.get('status', [])), {})
            units.append(dict(type=type_['id'], id=id_, title=manifest_value(text, type_.get('title')) or directory.name,
                              status=status, status_label=group.get('status_labels', {}).get(status, type_.get('status_labels', {}).get(status, status)), group=group.get('id', 'other'),
                              manifest=manifest, members=[]))
    owners = {}
    deepest_first = sorted(units, key=lambda u: -u['id'].count('/'))
    for path in sorted(selected):
        unit = next((u for u in deepest_first if path.startswith(u['id'] + '/')), None)
        if unit:
            unit['members'].append(dict(path=path, mtime=all_files[path][2]))
            owners[path] = {k: unit[k] for k in ('type', 'id', 'title')}
    return types, units, owners
