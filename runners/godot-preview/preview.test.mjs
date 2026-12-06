import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, cp, copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { rgb, runner, start } from './preview-probe.mjs';

const fixture = new URL('./fixtures/swatch/', import.meta.url);
const folderFixture = new URL('./fixtures/folder-pack/', import.meta.url);

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'repograph-preview-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function describe(env = process.env) {
  const result = spawnSync(process.execPath, [runner, 'describe'], { cwd: '/', env, encoding: 'utf8', timeout: 3000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

function scenes(root, target) {
  const result = spawnSync(process.execPath, [runner, 'scenes', root, target], {
    cwd: '/', env: { ...process.env, PATH: '', REPOGRAPH_GODOT: '' }, encoding: 'utf8', timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}

async function fakeExecutable(path, output = '') {
  await writeFile(path, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`, { mode: 0o700 });
}

function assertColor(file, expected) {
  const values = rgb(file);
  assert.ok(values.every((channel, index) => Math.abs(channel - expected[index]) < 12), `expected ${expected}, rendered ${values}`);
}

test('describe probes Godot 4 and Xvfb without requiring a project', async t => {
  const bin = await temp(t);
  const external = await temp(t);
  const env = { ...process.env, REPOGRAPH_GODOT: '', PATH: bin };
  const { requirements, ...description } = describe(env);
  assert.deepEqual(description, {
    protocol: 1, label: 'Godot 場景預覽', root_marker: 'project.godot', scene_extensions: ['tscn', 'scn'], target_extensions: ['png', 'json'], keep: ['.godot'], width: 1280, height: 720,
  });
  assert.deepEqual(requirements.map(({ id, ok }) => [id, ok]), [['godot', false], ['xvfb', false]]);
  for (const requirement of requirements) assert.match(requirement.fix, /請安裝/);

  const override = join(external, 'custom-godot');
  await Promise.all([fakeExecutable(join(bin, 'godot'), '4.7.stable.fake'), fakeExecutable(join(bin, 'Xvfb')), fakeExecutable(override, '3.6.stable.fake')]);
  assert.deepEqual(describe(env).requirements.map(({ ok, fix }) => [ok, fix]), [[true, null], [true, null]]);
  assert.deepEqual(describe({ ...env, REPOGRAPH_GODOT: override }).requirements.map(({ ok }) => ok), [false, true]);
  await fakeExecutable(override, '4.2.stable.fake');
  await rm(join(bin, 'godot'));
  assert.deepEqual(describe({ ...env, REPOGRAPH_GODOT: override }).requirements.map(({ ok }) => ok), [true, true]);
});

test('scenes finds a scene that directly references an image without starting Godot', () => {
  assert.deepEqual(scenes(fileURLToPath(fixture), 'target.png'), { scenes: ['main.tscn'] });
});

test('scenes follows directory references without treating the project root or entry point as dependencies', async t => {
  const root = await temp(t);
  await cp(folderFixture, root, { recursive: true });
  const before = await readdir(root, { recursive: true });
  assert.deepEqual(scenes(root, 'terrain/manifest.json'), { scenes: ['main.tscn'] });
  assert.deepEqual(await readdir(root, { recursive: true }), before);
});

test('scenes does not follow a project settings icon through to scenes that reference the settings file', () => {
  assert.deepEqual(scenes(fileURLToPath(folderFixture), 'icon.png'), { scenes: [] });
});

test('scenes returns no matches for missing or unused files', () => {
  const root = fileURLToPath(fixture);
  for (const target of ['missing.png', 'red.png']) assert.deepEqual(scenes(root, target), { scenes: [] });
});

test('scenes ranks exact paths before folder matches at the same depth and breaks ties with the main scene then path', async t => {
  const root = await temp(t);
  await cp(folderFixture, root, { recursive: true });
  await mkdir(join(root, '.hidden'));
  const target = 'terrain/manifest.json';
  const exact = `"res://${target}"`;
  const uid = 'uid://czxv7ykmp8hum';
  await Promise.all([
    writeFile(join(root, 'project.godot'), `[application]\nrun/main_scene="${uid}"\n`),
    writeFile(join(root, 'z-main.tscn'), `[gd_scene format=3 uid="${uid}"]\npath = ${exact}\n`),
    writeFile(join(root, 'a-direct.scn'), `RSRC\0res://${target}\0`),
    writeFile(join(root, 'b-direct.tscn'), exact),
    writeFile(join(root, 'z-through.tscn'), '"res://index.json"'),
    writeFile(join(root, 'index.json'), `{"manifest":${exact},"scene":"res://z-through.tscn"}`),
    writeFile(join(root, 'near-miss.tscn'), `"res://${target}.bak"\n"res://terrain-copy/"`),
    writeFile(join(root, 'oversized.tscn'), exact + ' '.repeat(2 * 1024 * 1024)),
    writeFile(join(root, '.hidden', 'ignored.tscn'), exact),
  ]);
  assert.deepEqual(scenes(root, target), { scenes: ['z-main.tscn', 'a-direct.scn', 'b-direct.tscn', 'z-through.tscn', 'main.tscn'] });
});

test('session ignores malformed lines, invalid operations, and show before open', async t => {
  const bin = await temp(t);
  const session = start({ ...process.env, PATH: bin, REPOGRAPH_GODOT: '' });
  t.after(session.cleanup);
  session.child.stdin.write('{broken\nnull\n[]\n{"op":"not-a-command"}\n');
  session.send({ op: 'open', workspace: 'relative', scene: 'main.tscn', frames: 'relative' });
  session.send({ op: 'show', trial: 0, changed: [] });
  session.child.stdin.end();
  await session.finished();
  assert.deepEqual(session.messages, []);
});

test('real Godot renders the original and each trial, rejects a damaged texture, and abandons older work', { timeout: 60_000 }, async t => {
  const missing = describe().requirements.filter(requirement => !requirement.ok);
  if (missing.length) return t.skip(missing.map(requirement => requirement.fix).join(' '));
  const root = await temp(t);
  const workspace = join(root, 'workspace');
  const frames = join(root, 'frames');
  const runtime = join(root, 'runtime');
  await Promise.all([cp(fixture, workspace, { recursive: true }), mkdir(frames), mkdir(runtime)]);
  const session = start({ ...process.env, TMPDIR: runtime });
  t.after(session.cleanup);
  session.send({ op: 'open', workspace, scene: 'main.tscn', frames, extra: true });

  async function show(trial, candidate) {
    if (candidate) {
      const next = join(workspace, 'target.tmp');
      await copyFile(join(workspace, `${candidate}.png`), next);
      await rename(next, join(workspace, 'target.png'));
    }
    const sent = performance.now();
    session.send({ op: 'show', trial, changed: candidate ? ['target.png'] : [], extra: true });
    return sent;
  }
  const frame = (trial, kind) => join(frames, String(trial), `${kind}.jpg`);
  async function ready(trial, sent, color) {
    const event = await session.event(trial, ['ready', 'failed']);
    const elapsed = performance.now() - sent;
    assert.deepEqual(event, { trial, state: 'ready' }, session.logs());
    assertColor(frame(trial, 'still'), color);
    t.diagnostic(`trial ${trial} show → correct still: ${Math.round(elapsed)} ms`);
    return elapsed;
  }

  const original = [240, 210, 20];
  const red = [232, 20, 30];
  const green = [25, 220, 45];
  const blue = [25, 45, 230];
  await ready(0, await show(0), original);
  const warm = [];
  warm.push(await ready(1, await show(1, 'red'), red));
  warm.push(await ready(2, await show(2, 'green'), green));
  warm.push(await ready(3, await show(3, 'blue'), blue));
  await show(4, 'broken');
  const damaged = await session.event(4, ['ready', 'failed']);
  assert.equal(damaged.state, 'failed', session.logs());
  assert.equal(damaged.message, '這份圖片無法匯入，請確認素材格式與內容正確。');
  assertColor(frame(3, 'still'), blue);
  await show(5, 'red');
  assert.deepEqual(await session.event(5, ['importing', 'ready', 'failed']), { trial: 5, state: 'importing' }, session.logs());
  const next = await show(6, 'green');
  warm.push(await ready(6, next, green));
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await access(frame(6, 'live')).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; })) break;
    await delay(25);
  }
  assertColor(frame(6, 'live'), green);
  assert.equal(session.messages.some(event => event.trial === 5 && event.state === 'ready'), false);
  assertColor(frame(0, 'still'), original);
  t.diagnostic(`slowest warm show → correct still: ${Math.round(Math.max(...warm))} ms`);

  session.send({ op: 'close' });
  await session.finished();
  assert.deepEqual(await readdir(runtime), []);
});
