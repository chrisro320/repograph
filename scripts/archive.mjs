import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceVersion } from './version.mjs';

const targets = { 'linux-x64': ['linux', 'x64'], 'windows-x64': ['win32', 'x64'], 'macos-arm64': ['darwin', 'arm64'] };
const target = process.argv[2];
if (process.argv.length !== 3 || !targets[target]) throw new Error('Usage: node scripts/archive.mjs <linux-x64|windows-x64|macos-arm64>');
if (targets[target][0] !== process.platform || targets[target][1] !== process.arch) throw new Error(`Cannot archive ${target} on ${process.platform}-${process.arch}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'target', 'cli-dist');
const name = `repograph-${workspaceVersion()}-${target}`;
const directory = join(output, name);
const archive = join(output, `${name}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`);
rmSync(directory, { recursive: true, force: true });
rmSync(archive, { force: true });
mkdirSync(directory, { recursive: true });
cpSync(join(root, 'target', 'desktop-stage'), directory, { recursive: true });
for (const name of readdirSync(root).filter(name => /^LICENSE-/.test(name) || /^README.*\.md$/.test(name))) {
  copyFileSync(join(root, name), join(directory, name));
}
const command = process.platform === 'win32' ? '7z' : 'tar';
const args = process.platform === 'win32' ? ['a', '-tzip', archive, name] : ['-czf', archive, name];
const result = spawnSync(command, args, { cwd: output, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
console.log(archive);
