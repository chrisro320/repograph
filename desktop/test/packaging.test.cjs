const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const asar = require('@electron/asar');
const packageConfig = require('../package.json');

const iconName = 'io.repograph.desktop-g3';
const posixOnly = { skip: process.platform === 'win32' && 'POSIX package permissions are required' };
const sourceIcon = fs.readFileSync(path.join(__dirname, '../icons/icon.png'));
const desktopEntry = [
  '[Desktop Entry]',
  'Type=Application',
  `Icon=${iconName}`,
  'StartupWMClass=Repograph',
  'Exec=/opt/Repograph/repograph-desktop %U',
  '',
].join('\n');
const identityChecker = import('../check-delivery.mjs').then(module => module.checkDesktopIdentity);

async function fixture(t, { desktopName = 'Repograph.desktop', appIcon = sourceIcon } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repograph-package-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'package');
  const entry = path.join(root, 'usr/share/applications/Repograph.desktop');
  const icon = path.join(root, 'usr/share/icons/hicolor/512x512/apps', `${iconName}.png`);
  const executable = path.join(root, 'opt/Repograph/repograph-desktop');
  const archive = path.join(root, 'opt/Repograph/resources/app.asar');
  const archiveSource = path.join(dir, 'asar-source');
  for (const file of [entry, icon, executable, archive, path.join(archiveSource, 'icons/icon.png')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  fs.writeFileSync(entry, desktopEntry);
  fs.writeFileSync(icon, sourceIcon);
  fs.writeFileSync(executable, '', { mode: 0o755 });
  fs.writeFileSync(path.join(archiveSource, 'package.json'), JSON.stringify({ desktopName }));
  fs.writeFileSync(path.join(archiveSource, 'icons/icon.png'), appIcon);
  await finished(await asar.createPackage(archiveSource, archive));
  return { root, entry, icon, executable };
}

test('Linux packages share G3 artwork without changing the installed desktop entry', () => {
  const { build } = packageConfig;
  assert.equal(packageConfig.name, 'repograph-desktop');
  assert.equal(packageConfig.desktopName, 'Repograph.desktop');
  assert.equal(build.appId, 'io.repograph.desktop');
  assert.equal(build.linux.executableName, 'repograph-desktop');
  assert.equal(build.linux.syncDesktopName, true);
  assert.equal(build.linux.icon, 'icons/icon.png');
  assert.equal(build.linux.desktop, undefined);
  assert.equal(build.deb.desktop.entry.StartupWMClass, undefined);
  assert.equal(build.deb.desktop.entry.Icon, iconName);
  assert.equal(build.appImage.desktop.entry.Icon, iconName);
  assert.ok(build.files.includes(build.linux.icon));
  assert.ok(build.linux.extraFiles.some(file => file.from === '../target/desktop-icon.png' && file.to === `${iconName}.png`));
  assert.ok(build.deb.fpm.includes(`icons/icon.png=/usr/share/icons/hicolor/512x512/apps/${iconName}.png`));
});

test('only a mounted AppImage adopts its own launcher identity before startup', () => {
  const main = require.resolve('../main.cjs');
  const load = createRequire(main);
  const appDir = path.resolve('mount');
  const image = { APPIMAGE: path.resolve('Repograph.AppImage'), APPDIR: appDir };
  const wmClass = packageConfig.build.appImage.desktop.entry.StartupWMClass;
  assert.equal(wmClass, 'io.repograph.AppImage');
  for (const [platform, env, dir, isPackaged, expected] of [
    ['linux', image, appDir, true, [`${wmClass}.desktop`]],
    ['linux', {}, appDir, true, []],
    ['linux', image, path.resolve('installed'), true, []],
    ['linux', image, appDir, false, []],
    ['darwin', image, appDir, true, []],
  ]) {
    const calls = [];
    const app = {
      isPackaged, setDesktopName: name => calls.push(name),
      requestSingleInstanceLock() { calls.push('lock'); return false; }, quit() {},
    };
    runInNewContext(fs.readFileSync(main, 'utf8'), {
      module: {}, require: id => id === 'electron' ? { app } : load(id),
      process: { platform, env, execPath: path.join(dir, 'repograph-desktop'), argv: [], cwd: () => dir },
    });
    assert.deepEqual(calls, [...expected, 'lock']);
  }
});

test('delivery identity check accepts the packaged artwork and association', posixOnly, async t => {
  const files = await fixture(t);
  const checkDesktopIdentity = await identityChecker;
  assert.equal(await checkDesktopIdentity(files.root), iconName);
});

test('delivery identity check rejects stale or mismatched desktop associations', posixOnly, async t => {
  const files = await fixture(t);
  const checkDesktopIdentity = await identityChecker;
  for (const [entry, error] of [
    [desktopEntry.replace(`Icon=${iconName}`, 'Icon=repograph-desktop'), /Icon/],
    [desktopEntry.replace('StartupWMClass=Repograph', 'StartupWMClass=repograph-desktop'), /StartupWMClass/],
    [desktopEntry.replace('Exec=/opt/Repograph/repograph-desktop %U', 'Exec=/opt/Repograph/other %U'), /Exec/],
    [desktopEntry + 'Icon=repograph-desktop\n', /重複/],
  ]) {
    fs.writeFileSync(files.entry, entry);
    await assert.rejects(checkDesktopIdentity(files.root), error);
  }
  fs.writeFileSync(files.entry, desktopEntry);
  fs.chmodSync(files.executable, 0o644);
  await assert.rejects(checkDesktopIdentity(files.root), /執行檔/);
});

test('delivery identity check requires the G3 theme payload at the resolved name', posixOnly, async t => {
  const files = await fixture(t);
  const checkDesktopIdentity = await identityChecker;
  fs.writeFileSync(files.icon, Buffer.from('stale icon'));
  await assert.rejects(checkDesktopIdentity(files.root), /G3/);
  fs.unlinkSync(files.icon);
  await assert.rejects(checkDesktopIdentity(files.root), /ENOENT/);
});

test('delivery identity check validates packaged Electron identity and window icon', posixOnly, async t => {
  const checkDesktopIdentity = await identityChecker;
  const wrongIdentity = await fixture(t, { desktopName: 'repograph-desktop.desktop' });
  await assert.rejects(checkDesktopIdentity(wrongIdentity.root), /desktopName/);
  const wrongIcon = await fixture(t, { appIcon: Buffer.from('stale icon') });
  await assert.rejects(checkDesktopIdentity(wrongIcon.root), /G3/);
});
