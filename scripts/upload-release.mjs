import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { workspaceVersion } from './version.mjs';

const [tag, kind] = process.argv.slice(2);
const validKinds = ['linux-x64-cli', 'windows-x64-cli', 'macos-arm64-cli', 'linux-desktop', 'windows-desktop', 'macos-desktop'];
if (process.argv.length !== 4 || !tag || !validKinds.includes(kind)) throw new Error('Usage: node scripts/upload-release.mjs <tag> <target-cli|platform-desktop>');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let files;
if (kind.endsWith('-cli')) {
  const target = kind.slice(0, -4);
  const suffix = target === 'windows-x64' ? 'zip' : 'tar.gz';
  files = [join(root, 'target', 'cli-dist', `repograph-${workspaceVersion()}-${target}.${suffix}`)];
} else {
  const output = join(root, 'desktop', 'dist');
  const extensions = kind === 'linux-desktop' ? ['.deb', '.AppImage'] : kind === 'windows-desktop' ? ['.exe'] : ['.dmg'];
  const names = readdirSync(output);
  files = extensions.flatMap(extension => {
    const matches = names.filter(name => name.endsWith(extension));
    if (matches.length !== 1) throw new Error(`Expected one ${extension} file in ${output}, found ${matches.length}`);
    return [join(output, matches[0])];
  });
}
for (let attempt = 1; attempt <= 3; attempt++) {
  const result = spawnSync('gh', ['release', 'upload', tag, ...files, '--clobber'], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status === 0) break;
  if (attempt === 3) throw new Error(`gh release upload failed after ${attempt} attempts`);
  await delay(attempt * 5000);
}
console.log(`Uploaded ${files.length} asset(s) to draft ${tag}`);
