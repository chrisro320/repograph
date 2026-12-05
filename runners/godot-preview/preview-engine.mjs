import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';

export const width = 1280;
export const height = 720;
const capture = new URL('./capture.gd', import.meta.url);
const invalidImport = /^valid\s*=\s*false\s*$/m;

async function within(root, path) {
  const file = await realpath(join(root, path));
  const fromRoot = relative(root, file);
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) throw new Error(`路徑不在預覽副本內：${path}`);
  return file;
}

async function replace(file, contents, suffix, mode) {
  const temp = `${file}.${suffix}.tmp`;
  try {
    await writeFile(temp, contents, { flag: 'wx', mode });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function prepareConfig(source, captureName, capturePath) {
  const sections = source.split(/(?=^[ \t]*\[[\w]+\][ \t]*(?:;.*)?\r?$)/m);
  const chapter = name => sections.findIndex(section => new RegExp(`^\\s*\\[${name}\\]`).test(section));
  function amend(name, update, lines) {
    const index = chapter(name);
    if (index < 0) sections.push(`\n[${name}]\n\n${lines}\n`);
    else sections[index] = `${update(sections[index]).trimEnd()}\n${lines}\n\n`;
  }
  const plugins = chapter('editor_plugins');
  if (plugins >= 0) sections.splice(plugins, 1);
  amend('autoload', section => section.replace(/^[ \t]*[^;=\r\n]+=[ \t]*"\*?res:\/\/addons\/([^"\r\n]+)"[ \t]*(?:;[^\r\n]*)?\r?\n?/gm,
    (line, path) => /(?:^|[\/_.-])(?:editor|mcp)(?=$|[\/_.-])/i.test(path) ? '' : line),
  `${captureName}="*res://${capturePath}"`);
  amend('application', section => section.replace(/^[ \t]*run\/disable_std(?:out|err)[ \t]*=[^\r\n]*\r?\n?/gm, ''),
  'run/disable_stdout=false\nrun/disable_stderr=false');
  return sections.join('');
}

function xAuthority() {
  const name = Buffer.from('MIT-MAGIC-COOKIE-1');
  const cookie = randomBytes(16);
  const data = Buffer.alloc(10 + name.length + cookie.length);
  data.writeUInt16BE(65535, 0);
  data.writeUInt16BE(name.length, 6);
  name.copy(data, 8);
  data.writeUInt16BE(cookie.length, 8 + name.length);
  cookie.copy(data, 10 + name.length);
  return data;
}

function launch(command, args, { cwd, env, extra = false, line = () => {} }) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe', ...(extra ? ['pipe'] : [])] });
  let result;
  const done = new Promise(resolve => {
    const finish = value => {
      result = value;
      resolve(value);
    };
    child.once('error', error => { if (!child.pid) finish({ error }); });
    child.once('exit', (code, signal) => finish({ code, signal }));
  });
  for (const [name, input] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
    createInterface({ input, crlfDelay: Infinity }).on('line', value => {
      line(value, name);
      process.stderr.write(`${value}\n`);
    });
  }
  async function stop() {
    if (!result) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 400);
      try { await done; } finally { clearTimeout(timer); }
    }
    for (const stream of child.stdio) stream?.destroy();
  }
  return { done, stop, pipe: child.stdio[3] };
}

async function until(signal, timeout, timeoutMessage, ...events) {
  signal.throwIfAborted();
  let abort;
  let timer;
  const interruption = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (timeout) timer = setTimeout(() => reject(new Error(timeoutMessage)), timeout);
  });
  try {
    return await Promise.race([...events, interruption]);
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
  }
}

function exited(result) {
  return result.error?.message ?? result.signal ?? `代碼 ${result.code}`;
}

function sceneError(line) {
  return /^(?:SCRIPT ERROR|ERROR):\s*(.+)/.exec(line)?.[1]?.trim();
}

function readOptional(file) {
  return readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

export class GodotPreview {
  constructor({ workspace, scene, frames }, { godot, xvfb }, signal, fatal) {
    Object.assign(this, { workspace, scene, frames, godot, xvfb, signal, fatal });
    this.suffix = `repograph_${randomBytes(8).toString('hex')}`;
    this.firstImport = true;
  }

  open() {
    return this.initialization ??= this.prepare();
  }

  async prepare() {
    if (!this.godot) throw new Error('找不到可用的 Godot 4.x，請確認 Godot 已安裝且執行檔路徑正確。');
    if (!this.xvfb) throw new Error('找不到 Xvfb，請安裝 xvfb 套件。');
    this.workspace = await realpath(this.workspace);
    await within(this.workspace, this.scene);
    this.temp = await mkdtemp(join(tmpdir(), 'repograph-godot-'));
    const env = { ...process.env, XDG_SESSION_TYPE: 'x11', NO_AT_BRIDGE: '1' };
    for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XAUTHORITY', 'AT_SPI_BUS_ADDRESS']) delete env[key];
    await Promise.all(['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'].map(key => {
      env[key] = join(this.temp, key);
      return mkdir(env[key], { mode: 0o700 });
    }));
    env.XAUTHORITY = join(this.temp, 'Xauthority');
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${join(this.temp, 'disabled-dbus')}`;
    await writeFile(env.XAUTHORITY, xAuthority(), { mode: 0o600 });
    this.env = env;

    await mkdir(join(this.workspace, '.godot'), { recursive: true });
    this.cache = await within(this.workspace, '.godot');
    const capturePath = `.godot/${this.suffix}.gd`;
    this.script = join(this.workspace, capturePath);
    await copyFile(capture, this.script);
    const config = await within(this.workspace, 'project.godot');
    const original = await readFile(config);
    const mode = (await stat(config)).mode & 0o777;
    await replace(config, prepareConfig(original.toString('utf8'), `RepoGraphCapture_${this.suffix}`, capturePath), this.suffix, mode);
    this.config = { file: config, original, mode };

    this.signal.throwIfAborted();
    this.display = launch(this.xvfb, ['-displayfd', '3', '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp', '-auth', env.XAUTHORITY], { env, extra: true });
    const number = new Promise(resolve => {
      const lines = createInterface({ input: this.display.pipe, crlfDelay: Infinity });
      lines.once('line', value => resolve(/^\d+$/.test(value) ? value : null));
    });
    const display = await until(this.signal, 4000, '啟動 Xvfb 逾時。', number, this.display.done.then(() => null));
    if (display === null) throw new Error('無法啟動預覽專用的 Xvfb。');
    env.DISPLAY = `:${display}`;
    void this.display.done.then(result => this.fatal(new Error(`預覽專用的 Xvfb 已停止（${exited(result)}）。`)));
  }

  start(args, env, line) {
    return launch(this.godot, ['--path', this.workspace, ...args], { cwd: this.workspace, env, line });
  }

  async importChanges(pending, signal, emit) {
    const files = [];
    for (const file of pending) {
      const sidecar = await within(this.workspace, `${file}.import`).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (sidecar && !/^importer\s*=\s*"(?:keep|skip)"\s*$/m.test(await readFile(sidecar, 'utf8'))) files.push({ file, sidecar });
    }
    signal.throwIfAborted();
    if (!this.firstImport && !files.length) return;
    emit('importing');
    const editor = join(this.cache, 'editor');
    await mkdir(editor, { recursive: true });
    await within(this.workspace, '.godot/editor');
    if (this.firstImport) {
      const names = await readdir(editor);
      await Promise.all(names.filter(name => /^filesystem_cache\d+$/.test(name)).map(name => rm(join(editor, name), { force: true })));
    }
    if (files.length) {
      const update = join(editor, 'filesystem_update4');
      for (const { file, sidecar } of files) {
        const contents = await readFile(sidecar, 'utf8');
        if (invalidImport.test(contents)) {
          const hash = createHash('md5').update(`res://${file}`).digest('hex');
          await rm(join(this.cache, 'imported', `${basename(file)}-${hash}.md5`), { force: true });
          await replace(sidecar, contents.replace(invalidImport, 'valid=true'), this.suffix, (await stat(sidecar)).mode & 0o777);
        }
      }
      await appendFile(update, files.map(({ file }) => `res://${file}\n`).join(''));
    }
    signal.throwIfAborted();
    const importer = this.start(['--headless', '--import', '--disable-crash-handler'], this.env);
    try {
      const result = await until(signal, 60_000, '匯入素材逾時。', importer.done);
      if (result.code !== 0) throw new Error(`Godot 無法匯入專案素材（${exited(result)}）。`);
      signal.throwIfAborted();
      this.firstImport = false;
      for (const { file, sidecar } of files) {
        const imported = await readOptional(sidecar);
        if (!imported || invalidImport.test(imported)) {
          const asset = file.toLowerCase().endsWith('.png') ? '圖片' : '素材';
          throw new Error(`這份${asset}無法匯入，請確認素材格式與內容正確。`);
        }
      }
    } finally {
      await importer.stop();
    }
  }

  async show(trial, pending, signal, emit) {
    await this.importChanges(pending, signal, emit);
    signal.throwIfAborted();
    pending.clear();
    emit('loading');
    const frames = join(this.frames, String(trial));
    await mkdir(frames);
    signal.throwIfAborted();
    const marker = `REPOGRAPH_FRAME_${this.suffix}_${trial}`;
    const env = { ...this.env, REPOGRAPH_FRAME_DIR: frames, REPOGRAPH_FRAME_MARKER: marker, REPOGRAPH_FRAME_SIZE: `${width}x${height}` };
    let firstFrame;
    const rendered = new Promise(resolve => { firstFrame = resolve; });
    const engine = this.start(['--display-driver', 'x11', '--audio-driver', 'Dummy', '--position', '0,0', '--resolution', `${width}x${height}`, '--single-window', '--max-fps', '30', '--disable-crash-handler', `res://${this.scene}`], env, (line, stream) => {
      if (stream === 'stdout' && line === marker) firstFrame({ ready: true });
      else {
        const error = sceneError(line);
        if (error) firstFrame({ error });
      }
    });
    const stopped = engine.done.then(result => ({ error: `Godot 已停止（${exited(result)}）。` }));
    try {
      const result = await until(signal, 20_000, '載入場景或擷取第一張畫面逾時。', rendered, stopped);
      if (!result.ready) throw new Error(`無法載入場景：${result.error}`);
      const still = await stat(join(frames, 'still.jpg'));
      if (!still.isFile() || !still.size) throw new Error('Godot 沒有存下場景畫面。');
      signal.throwIfAborted();
      emit('ready');
      const exit = await until(signal, null, null, stopped);
      throw new Error(exit.error);
    } finally {
      await engine.stop();
    }
  }

  async close() {
    await this.display?.stop();
    const restore = this.config && replace(this.config.file, this.config.original, this.suffix, this.config.mode);
    await Promise.all([
      restore,
      this.script && rm(this.script, { force: true }),
      this.temp && rm(this.temp, { recursive: true, force: true }),
    ]);
  }
}
