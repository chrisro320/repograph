#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { constants, accessSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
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

function describe({ godot, xvfb }) {
  send({
    protocol: 1,
    label: 'Godot 場景預覽',
    root_marker: 'project.godot',
    scene_extensions: ['tscn', 'scn'],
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
else if (process.argv[2] === 'session') await session();
else {
  process.stderr.write('用法：preview.mjs describe 或 preview.mjs session\n');
  process.exitCode = 1;
}
