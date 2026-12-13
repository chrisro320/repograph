import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceVersion } from '../../scripts/version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const target = join(root, 'target');
const windows = process.platform === 'win32';
const extension = windows ? '.exe' : '';
const args = process.argv.slice(2);
const unknownArg = args.find(arg => arg !== '--extension-only' && arg !== '--prebuilt-web');
if (unknownArg !== undefined) throw new Error(`Unknown argument: ${unknownArg}`);
const prebuiltWeb = args.includes('--prebuilt-web') || process.env.REPOGRAPH_PREBUILT_WEB === '1';

function run(command, args, cwd = root) {
  console.log(`> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: windows && command === 'npm' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

function copyExecutable(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  if (!windows) chmodSync(to, 0o755);
}

function buildExtension() {
  const source = join(root, 'extensions/code-symbols');
  const build = join(target, 'code-symbols');
  const dest = join(target, 'extension-packages/code-symbols');
  run('cargo', ['build', '--release', '--locked', '--manifest-path', join(source, 'Cargo.toml'), '--target-dir', build]);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  copyExecutable(join(build, 'release', `code-symbols${extension}`), join(dest, 'bin', `code-symbols${extension}`));
  const manifest = readFileSync(join(source, 'plugin.toml'), 'utf8');
  const stagedManifest = windows ? manifest.replace('program = "bin/code-symbols"', 'program = "bin/code-symbols.exe"') : manifest;
  if (windows && stagedManifest === manifest) throw new Error('The code-symbols manifest did not contain the expected program path');
  writeFileSync(join(dest, 'plugin.toml'), stagedManifest);
  copyFileSync(join(source, 'THIRD-PARTY-NOTICES.txt'), join(dest, 'THIRD-PARTY-NOTICES.txt'));
  return dest;
}

if (args.includes('--extension-only')) {
  console.log(buildExtension());
} else {
  if (!((process.platform === 'linux' && process.arch === 'x64') ||
        (process.platform === 'win32' && process.arch === 'x64') ||
        (process.platform === 'darwin' && process.arch === 'arm64'))) {
    throw new Error(`Unsupported host: ${process.platform}-${process.arch}`);
  }
  const version = workspaceVersion();
  for (const manifest of ['desktop/package.json', 'web/package.json']) {
    const declared = JSON.parse(readFileSync(join(root, manifest), 'utf8')).version;
    if (declared !== version) throw new Error(`${manifest} version ${declared} does not match workspace version ${version}`);
  }
  if (prebuiltWeb) {
    if (!existsSync(join(root, 'web/dist/index.html'))) {
      throw new Error('Missing web/dist/index.html; build the web bundle before using prebuilt web assets');
    }
  } else {
    run('npm', ['ci'], join(root, 'web'));
    run('npm', ['run', 'build'], join(root, 'web'));
  }
  run('cargo', ['build', '--locked', '--release', '-p', 'repograph']);
  const builtExtension = buildExtension();
  if (process.platform === 'linux') copyFileSync(join(root, 'desktop/icons/icon.png'), join(target, 'desktop-icon.png'));
  const dest = join(target, 'desktop-stage');
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  copyExecutable(join(target, 'release', `repograph${extension}`), join(dest, `repograph${extension}`));
  mkdirSync(join(dest, 'packs'), { recursive: true });
  for (const name of readdirSync(join(root, 'packs')).filter(name => name.endsWith('.toml'))) {
    copyFileSync(join(root, 'packs', name), join(dest, 'packs', name));
  }
  cpSync(builtExtension, join(dest, 'extensions/code-symbols'), { recursive: true });
  if (process.platform !== 'linux') {
    for (const runner of ['decisions', 'pi-assistant']) {
      const source = join(root, 'runners', runner);
      const output = join(dest, 'extensions', runner);
      mkdirSync(output, { recursive: true });
      for (const name of readdirSync(source)) {
        if (runner === 'decisions' && name === 'mock.mjs') continue;
        if (name === 'plugin.toml' || (name.endsWith('.mjs') && !name.endsWith('.test.mjs'))) {
          if (name.endsWith('.mjs')) copyExecutable(join(source, name), join(output, name));
          else copyFileSync(join(source, name), join(output, name));
        }
      }
      if (!readdirSync(output).includes('plugin.toml')) throw new Error(`Missing ${runner}/plugin.toml`);
    }
  }
  console.log(`Staged resources: ${dest}`);
}
