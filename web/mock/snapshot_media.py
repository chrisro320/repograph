import fnmatch
import hashlib
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess

from PIL import Image, ImageOps

from demo_art import RAIN
from snapshot_config import classification, repograph


def within(path, prefix):
    return path == prefix or path.startswith(prefix + '/')


def preview(image, target, edge):
    image = ImageOps.exif_transpose(image)
    image.thumbnail((edge, edge))
    image.save(target, format='WEBP', quality=79)


def retain_blob(media, git, rev, path, kind):
    dest = media / 'blob' / rev / (path + ('.webp' if kind == 'image' else ''))
    if dest.exists():
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    blob = git('show', f'{rev}:{path}')
    if kind == 'image':
        with Image.open(BytesIO(blob)) as image:
            preview(image, dest, 920)
    else:
        dest.write_bytes(blob)


def retain_media(root, media, all_files):
    def retain(path, edge):
        node, ext, mtime = all_files[path]
        kind = node['kind']
        source = root / path
        width = height = None
        save = media / 'file' / path
        save.parent.mkdir(parents=True, exist_ok=True)
        if kind == 'image':
            with Image.open(source) as image:
                width, height = image.size
                preview(image, Path(str(save) + '.webp'), edge)
        elif kind == 'video':
            shutil.copyfile(source, save)
            frame = subprocess.check_output(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', str(source), '-frames:v', '1',
                                             '-c:v', 'png', '-threads', '1', '-f', 'image2pipe', '-'])
            with Image.open(BytesIO(frame)) as image:
                preview(image, Path(str(save) + '.webp'), edge)
        else:
            shutil.copyfile(source, save)
        return dict(path=path, name=node['name'], kind=kind, ext=ext, size=node['size'], mtime=mtime,
                    zone=node['zone'], width=width, height=height, status='unreviewed', content_changed=False,
                    **classification('assets', path), fields={}, tags=[], cleanup=None, inbound=0, dup_group=None, has_provenance=False)

    paths = sorted(p for p, (node, _, _) in all_files.items() if node['kind'] in ('image', 'model', 'video', 'audio'))
    extra = [p for p in paths if within(p, 'viewer/public/swatches')]
    curated = [p for p in paths if p not in extra and p != RAIN]
    if not len(curated) < 120 < len(curated)+len(extra):
        raise ValueError('The paging scenario must cross the 120-item boundary, unlike the default gallery.')
    return [retain(p, 920) for p in curated], [retain(p, 320) for p in extra], [retain(RAIN, 920)]


def capture_media_refs(root, env, assets):
    paths = {asset['path'] for asset in assets}
    dirs = {p.as_posix() for path in paths for p in Path(path).parents if p != Path('.')}
    response = repograph('refs', '', '--repo', root, '--json', '--lang', 'en', env=env)
    inbound = {}
    for ref in json.loads(response)['outbound']:
        target = ref['target']
        if (ref['target_type'] == 'file' and target in paths) or (ref['target_type'] == 'dir' and target in dirs):
            inbound.setdefault(target, []).append(ref)
    return dict(sorted(inbound.items()))


def cleanup_metadata(root, config, all_files, assets, inbound, templates):
    def ephemeral(source):
        file = Path(source)
        return (all_files[source][0]['role'] == 'ephemeral' or any(d in config['scan']['noise_dirs'] for d in file.parts[:-1])
                or any(fnmatch.fnmatchcase(file.name, pat) for pat in config['scan']['noise_files']))

    fingerprints, sidecars = {}, {}
    for asset in assets:
        path = asset['path']
        asset['protect'] = ['used'] if any(not ephemeral(ref['from']) for ref in inbound.get(path, [])) else []
        if all_files[path][0]['role'] in ('canonical', 'production', 'code'):
            asset['protect'].append('protected_zone')
        with (root / path).open('rb') as stream:
            fingerprints[path] = hashlib.file_digest(stream, 'sha256').hexdigest()
        for template in templates:
            companion = template.replace('{path}', path)
            if companion in all_files:
                content = (root / companion).read_bytes()
                sidecars[companion] = dict(path=companion, size=len(content), language='plaintext', truncated=False,
                                          content=content.decode('utf-8', errors='replace'))
    return fingerprints, sidecars
