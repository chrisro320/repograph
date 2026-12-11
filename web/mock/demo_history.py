import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from demo_art import BASELINE, CONTOURS, COPY, DEMO, RAIN, generate

HERE = Path(__file__).resolve().parent
ENV = {**{key: value for key, value in os.environ.items() if not key.startswith('GIT_')},
       'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull, 'TZ': 'UTC', 'LC_ALL': 'C.UTF-8',
       'GIT_AUTHOR_NAME': 'Ternline Survey Team', 'GIT_AUTHOR_EMAIL': 'survey@example.invalid',
       'GIT_COMMITTER_NAME': 'Ternline Survey Team', 'GIT_COMMITTER_EMAIL': 'survey@example.invalid'}


def replay(root):
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], env=ENV)

    def copy(*paths):
        for path in paths:
            src, dst = DEMO / path, root / path
            if src.is_dir():
                shutil.copytree(src, dst, dirs_exist_ok=True)
            else:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dst)

    def write(path, content):
        (root / path).write_text(content, encoding='utf-8')

    step = 0

    def commit(subject, body=''):
        nonlocal step
        step += 1
        ENV['GIT_AUTHOR_DATE'] = ENV['GIT_COMMITTER_DATE'] = f'2026-11-{step+15:02}T09:30:00+00:00'
        git('add', '-A')
        git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', subject, '-m', body)

    git('init', '--quiet', '--initial-branch=main', '--object-format=sha1', '--template=')
    git('config', 'core.autocrlf', 'false')
    git('config', 'core.filemode', 'false')
    git('config', 'core.quotePath', 'false')
    copy('.gitignore', 'README.md', 'GUIDE.md', 'repograph.toml', 'docs/visual-language.md')
    (root / CONTOURS).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(DEMO / BASELINE, root / CONTOURS)
    commit('Record the visual language and baseline chart', 'Keep original contrast studies with the atlas.')
    copy(CONTOURS)
    commit('Mark the channel approach on the contour study', 'Compare both revisions before adopting the revised approach.')
    copy('docs/decisions.md', 'docs/design', 'docs/drafts', 'docs/schema', 'docs/archive')
    commit('Document the offline survey workflow')
    copy('viewer/package.json', 'viewer/src')
    entry = root / 'viewer/src/main.ts'
    final_entry = entry.read_text(encoding='utf-8')
    entry.write_text(final_entry.replace('cellSize: CELL_SIZE', 'cellSize: 32'), encoding='utf-8')
    chart_view = root / 'viewer/src/render/chartView.ts'
    final_view = chart_view.read_text(encoding='utf-8')
    chart_view.write_text(final_view + "\nexport const legacyContourFill = () => '#347585';\n", encoding='utf-8')
    commit('Wire the first chart viewer')
    copy('design/palette/README.md')
    (root / 'design/explore').mkdir()
    (root / 'design/palette/README.md').rename(root / 'design/explore/README.md')
    commit('Add the field palette notebook')
    git('mv', 'design/explore/README.md', 'design/palette/README.md')
    (root / 'design/explore').rmdir()
    commit('Move contrast notes into the field palette', 'Keep the reference image and the notebook in the same folder.')
    copy('design')
    commit('Add release artwork and instrument studies')
    chart_view.write_text(final_view, encoding='utf-8')
    commit('Remove the legacy contour fill', 'The chart renderer now follows the active contour layer palettes.')
    copy('reference', 'work-items', 'viewer/public', 'scratch/README.md', 'scratch/stale-contact-sheet.png')
    commit('Collect the field exhibits and review tasks')
    entry.write_text(final_entry, encoding='utf-8')
    commit('Use the configured chart cell size', 'The tablet viewer now reads its display resolution from the shared settings.')
    (root / '.git/info').mkdir(exist_ok=True)
    write('.git/info/exclude', '/scratch/shots/\n/viewer/dist/\n')
    copy(RAIN, COPY)
    sources = {path.relative_to(DEMO) for path in DEMO.rglob('*') if path.is_file()}
    replayed = {path.relative_to(root) for path in root.rglob('*') if path.is_file() and '.git' not in path.relative_to(root).parts}
    if sources != replayed:
        raise ValueError(f'History replay must match the demo tree: {sorted(sources ^ replayed)}')
    total = 0
    for path in sorted(replayed):
        content = (root / path).read_bytes()
        if len(content) >= 300_000 or content != (DEMO / path).read_bytes():
            raise ValueError(f'{path} exceeds the demo per-file limit or differs from the source.')
        total += len(content)
        os.utime(root / path, (1795599000, 1795599000))
    if total >= 3_000_000:
        raise ValueError(f'Demo source must be smaller than 3 MB: {total} bytes')


if __name__ == '__main__':
    if sys.argv[1:] == ['--refresh-art']:
        generate(DEMO)
    elif sys.argv[1:]:
        raise SystemExit('Usage: make-media.sh [--refresh-art]')
    with TemporaryDirectory(prefix='ternline-demo-') as directory:
        replay(Path(directory))
        subprocess.run([sys.executable, '-B', str(HERE / 'snapshot.py'), directory, str(HERE)], env=ENV, check=True)
