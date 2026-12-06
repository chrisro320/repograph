#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { constants, accessSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { GodotPreview, width, height } from './preview-engine.mjs';

function executable(name) {
  const choices = name.includes('/') ? [resolve(name)] : (process.env.PATH ?? '').split(':').map(dir => resolve(dir, name));
  for (const choice of choices) {
    try {
      if (!statSync(choice).isFile()) continue;
      accessSync(choice, constants.X_OK);
      return choice;
    } catch {}
  }
  return null;
}

function dependencies() {
  const godot = executable(process.env.REPOGRAPH_GODOT || 'godot');
  const probe = godot && spawnSync(godot, ['--version'], { encoding: 'utf8', timeout: 1200, killSignal: 'SIGKILL' });
  return { godot: probe?.status === 0 && /^4\./.test(probe.stdout.trim()) ? godot : null, xvfb: executable('Xvfb') };
}

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const absolutePath = path => typeof path === 'string' && !path.includes('\0') && isAbsolute(path);
const relativePath = path => typeof path === 'string' && path.length > 0 && !isAbsolute(path) && !/[\\\x00-\x1f]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

const rootMarker = 'project.godot';
const sceneExtensions = ['tscn', 'scn'];
const scanExtensions = new Set([...sceneExtensions, 'tres', 'res', 'gd', 'gdshader', 'gdshaderinc', 'json', 'cfg', 'ini', 'txt', 'csv', 'xml', 'cs', 'gdextension']);
const resourcePath = /"res:\/\/([^"\r\n\0]*)"|'res:\/\/([^'\r\n\0]*)'|res:\/\/([^\s"'`\x00-\x1f()[\]{},;]*)/g;
const binaryResourcePath = /res:\/\/([^\x00-\x1f]*)\0/g;
const extension = path => extname(path).slice(1).toLowerCase();
const maxSourceSize = 2 * 1024 * 1024;

function readSource(file, info = statSync(file, { throwIfNoEntry: false })) {
  if (info?.isFile() && info.size <= maxSourceSize) return readFileSync(file, 'utf8');
}

function indexReferences(references, path, source, pattern = resourcePath) {
  for (const match of source.matchAll(pattern)) {
    const dependency = match[1] ?? match[2] ?? match[3];
    const users = references.get(dependency);
    if (users) users.add(path);
    else references.set(dependency, new Set([path]));
  }
}

function scanProject(root, config, references) {
  const mainSetting = /^[ \t]*run\/main_scene[ \t]*=[ \t]*"([^"\r\n]+)"/m;
  const mainRef = mainSetting.exec(config)?.[1];
  const mainUid = mainRef?.startsWith('uid://') ? mainRef : undefined;
  let mainScene = mainRef?.startsWith('res://') ? mainRef.slice(6) : undefined;
  indexReferences(references, rootMarker, config.replace(mainSetting, ''));

  const directories = [''];
  while (directories.length) {
    const directory = directories.pop();
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) directories.push(`${directory}${entry.name}/`);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extension(entry.name);
      if (!scanExtensions.has(ext)) continue;
      const path = `${directory}${entry.name}`;
      const source = readSource(join(root, path));
      if (!source) continue;
      if (mainUid && ext === 'tscn' && /^\[gd_scene\b[^\r\n]*\buid="([^"\r\n]+)"/m.exec(source)?.[1] === mainUid) mainScene = path;
      indexReferences(references, path, source, source.startsWith('RSRC') ? binaryResourcePath : resourcePath);
    }
  }
  return mainScene;
}

function findScenes(root, target) {
  if (!statSync(join(root, target), { throwIfNoEntry: false })?.isFile()) return [];
  const marker = join(root, rootMarker);
  const markerInfo = statSync(marker, { throwIfNoEntry: false });
  if (!markerInfo?.isFile()) return [];

  const references = new Map();
  const mainScene = scanProject(root, readSource(marker, markerInfo) ?? '', references);
  const start = { path: target, depth: 0, viaFolder: false };
  const queue = [start];
  const visited = new Map([[target, start]]);
  const expandedFolders = new Set();
  function visit(reference, depth, viaFolder) {
    const users = references.get(reference);
    if (!users) return;
    for (const path of users) {
      const known = visited.get(path);
      if (known) {
        if (known.depth === depth && !viaFolder) known.viaFolder = false;
      } else {
        const hit = { path, depth, viaFolder };
        visited.set(path, hit);
        queue.push(hit);
      }
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const { path, depth, viaFolder } = queue[i];
    if (path === rootMarker) continue;
    visit(path, depth + 1, viaFolder);
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    if (folder && !expandedFolders.has(folder)) {
      expandedFolders.add(folder);
      visit(folder, depth + 1, true);
      visit(folder.slice(0, -1), depth + 1, true);
    }
  }
  return queue.filter(hit => hit.depth > 0 && sceneExtensions.includes(extension(hit.path)))
    .sort((a, b) => a.depth - b.depth || Number(a.viaFolder) - Number(b.viaFolder)
      || Number(b.path === mainScene) - Number(a.path === mainScene)
      || Number(a.path > b.path) - Number(a.path < b.path))
    .map(hit => hit.path);
}

function describe({ godot, xvfb }) {
  send({
    protocol: 1,
    label: 'Godot 場景預覽',
    root_marker: rootMarker,
    scene_extensions: sceneExtensions,
    target_extensions: ['png', 'json'],
    keep: ['.godot'],
    requirements: [
      { id: 'godot', label: 'Godot 4.x', ok: !!godot, fix: godot ? null : '請安裝 Godot 4.x，將 godot 加入 PATH，或用 REPOGRAPH_GODOT 指定執行檔路徑。' },
      { id: 'xvfb', label: 'Xvfb', ok: !!xvfb, fix: xvfb ? null : '請安裝 xvfb 套件，並確認 Xvfb 在 PATH 中。' },
    ],
    width,
    height,
  });
}

async function session() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lifetime = new AbortController();
  let preview;
  let job;
  let queue = Promise.resolve();
  const pending = new Set();
  const closed = new Promise(done => lifetime.signal.addEventListener('abort', done, { once: true }));

  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    job?.controller.abort();
    lines.close();
    process.stdin.destroy();
  }

  function fatal(error) {
    if (lifetime.signal.aborted) return;
    send({ state: 'fatal', message: error.message });
    close();
  }

  async function run(trial, signal) {
    if (signal.aborted) return;
    try {
      await preview.open();
    } catch (error) {
      fatal(error);
      return;
    }
    if (signal.aborted) return;
    const emit = (state, message) => {
      if (!signal.aborted) send(message ? { trial, state, message } : { trial, state });
    };
    try {
      await preview.show(trial, pending, signal, emit);
    } catch (error) {
      emit('failed', error.message);
    }
  }

  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  process.stdout.on('error', close);
  process.stdin.on('error', close);
  lines.on('close', close);
  lines.on('line', line => {
    if (lifetime.signal.aborted) return;
    let input;
    try { input = JSON.parse(line); } catch { return; }
    if (input?.op === 'close') close();
    else if (input?.op === 'open' && !preview && absolutePath(input.workspace) && absolutePath(input.frames) && relativePath(input.scene)) {
      preview = new GodotPreview(input, dependencies(), lifetime.signal, fatal);
    } else if (input?.op === 'show' && preview && Number.isSafeInteger(input.trial) && input.trial >= 0 && (!job || input.trial > job.trial) && Array.isArray(input.changed) && input.changed.every(relativePath)) {
      job?.controller.abort();
      for (const file of input.changed) pending.add(file);
      const { trial } = input;
      const controller = new AbortController();
      job = { trial, controller };
      queue = queue.then(() => run(trial, controller.signal));
    }
  });

  await closed;
  await queue;
  try { await preview?.close(); } catch (error) { process.stderr.write(`${error.message}\n`); }
}

if (process.argv[2] === 'describe') describe(dependencies());
else if (process.argv[2] === 'scenes' && absolutePath(process.argv[3]) && relativePath(process.argv[4])) {
  send({ scenes: findScenes(process.argv[3], process.argv[4]) });
}
else if (process.argv[2] === 'session') await session();
else {
  process.stderr.write('用法：preview.mjs describe、preview.mjs scenes <root> <target> 或 preview.mjs session\n');
  process.exitCode = 1;
}
