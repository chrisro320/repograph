const os = require('node:os');
const path = require('node:path');

function platformDirs(platform = process.platform, env = process.env, home = os.homedir()) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const absolute = value => typeof value === 'string' && paths.isAbsolute(value) ? value : null;
  let config, data, cache;
  if (platform === 'darwin') {
    config = data = paths.join(home, 'Library', 'Application Support');
    cache = paths.join(home, 'Library', 'Caches');
  } else if (platform === 'win32') {
    config = data = absolute(env.APPDATA) || paths.join(home, 'AppData', 'Roaming');
    cache = absolute(env.LOCALAPPDATA) || paths.join(home, 'AppData', 'Local');
  } else {
    config = absolute(env.XDG_CONFIG_HOME) || paths.join(home, '.config');
    data = absolute(env.XDG_DATA_HOME) || paths.join(home, '.local', 'share');
    cache = absolute(env.XDG_CACHE_HOME) || paths.join(home, '.cache');
  }
  return { config: paths.join(config, 'repograph'), data: paths.join(data, 'repograph'), cache: paths.join(cache, 'repograph') };
}

function windowOptions(platform = process.platform) {
  return platform === 'darwin'
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
    : { frame: false };
}

function menuTemplate(platform = process.platform) {
  return platform === 'darwin' ? [{ role: 'appMenu' }, { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }] : null;
}

function isShortcutInput(input, platform = process.platform) {
  return input.type === 'keyDown' && !input.alt &&
    (platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta);
}

function serverBinary(resources, development, packaged, platform = process.platform) {
  return path.join(packaged ? resources : development, platform === 'win32' ? 'repograph.exe' : 'repograph');
}

module.exports = { platformDirs, windowOptions, menuTemplate, isShortcutInput, serverBinary };
