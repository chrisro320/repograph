import assert from 'node:assert/strict';
import { cp, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rgb, start } from './preview-probe.mjs';

const swatch = fileURLToPath(new URL('./fixtures/swatch/', import.meta.url));
const manifest = 'wc3/30-minutes/manifest.json';

async function copyWorkspace(source, workspace) {
  const excluded = new Set(['.git', '.repograph', '.godot']);
  await cp(source, workspace, {
    recursive: true,
    filter: async path => !excluded.has(basename(path)) && !(await lstat(path)).isSymbolicLink(),
  });
}

function swatchColor(frame, expected) {
  const color = [...rgb(frame)];
  assert.ok(color.every((channel, index) => Math.abs(channel - expected[index]) < 12), `色票不符：預期 ${expected}，實際 ${color}`);
  return color;
}

function terrainColor(frame, expected) {
  const pixels = rgb(frame, 96, 54);
  let red = 0, green = 0, blue = 0;
  for (let y = 15; y < 45; y++) {
    for (let x = 20; x < 76; x++) {
      const pixel = (y * 96 + x) * 3;
      red += pixels[pixel];
      green += pixels[pixel + 1];
      blue += pixels[pixel + 2];
    }
  }
  const color = [red, green, blue].map(value => Math.round(value / (30 * 56)));
  const [r, g, b] = color;
  const matches = expected === '雪地' ? Math.min(r, g, b) > 100 && Math.abs(r - b) < 30
    : expected === '棕色' ? r - b > 12 && r - g > 2
    : g - r > 6 && g - b > 10;
  assert.ok(matches, `地形顏色不符：預期${expected}，畫面中央平均 RGB ${color}`);
  return color;
}

async function terrainCandidates(directory, workspace) {
  const original = JSON.parse(await readFile(join(workspace, manifest), 'utf8'));
  const make = async (suffix, color) => {
    const updated = { ...original, source: { ...original.source, groundTiles: original.source.groundTiles.map(tile => `${tile[0]}${suffix}`) } };
    const file = join(directory, `${suffix}.json`);
    await writeFile(file, JSON.stringify(updated));
    return { file, color };
  };
  const broken = join(directory, 'broken.json');
  await writeFile(broken, '{invalid');
  return { picks: await Promise.all([make('drt', '棕色'), make('grs', '綠色')]), broken };
}

async function benchmark({ title, source, scene, target, original, candidates, verify, importOnSwap }) {
  const directory = await mkdtemp(join(tmpdir(), 'repograph-godot-bench-'));
  const workspace = join(directory, 'workspace');
  const frames = join(directory, 'frames');
  const runtime = join(directory, 'runtime');
  let session;
  const interrupted = () => session?.child.kill('SIGTERM');
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    await Promise.all([copyWorkspace(source, workspace), mkdir(frames), mkdir(runtime)]);
    const { picks, broken } = await candidates(directory, workspace);
    session = start({ ...process.env, TMPDIR: runtime });
    session.send({ op: 'open', workspace, scene, frames });

    async function show(trial, file) {
      if (file) {
        const targetFile = join(workspace, target);
        const next = `${targetFile}.new`;
        await copyFile(file, next);
        await rename(next, targetFile);
      }
      const sent = performance.now();
      session.send({ op: 'show', trial, changed: file ? [target] : [] });
      const event = await session.event(trial, ['ready', 'failed'], 85_000);
      const events = session.messages.filter(message => message.trial === trial);
      const loading = events.find(message => message.state === 'loading');
      const elapsed = session.timestamps.get(event) - sent;
      return { event, elapsed, loading: loading ? session.timestamps.get(loading) - sent : null, importing: events.some(message => message.state === 'importing') };
    }

    async function measure(trial, { file, color }) {
      const result = await show(trial, file);
      assert.equal(result.event.state, 'ready', `${result.event.message ?? ''}\n${session.logs()}`);
      assert.equal(result.importing, trial === 0 || importOnSwap);
      const measured = verify(join(frames, String(trial), 'still.jpg'), color);
      console.log(`${title} ${String(trial).padStart(2)}：${Math.round(result.elapsed)} ms，載入前 ${Math.round(result.loading)} ms，載入至畫面 ${Math.round(result.elapsed - result.loading)} ms，RGB ${measured}`);
      return result.elapsed;
    }

    const cold = await measure(0, { color: original });
    const warm = [];
    for (let trial = 1; trial <= 10; trial++) warm.push(await measure(trial, picks[(trial - 1) % picks.length]));
    const within = warm.filter(value => value <= 5000).length;
    console.log(`${title}：冷啟動 ${Math.round(cold)} ms，暖試換最慢 ${Math.round(Math.max(...warm))} ms，5 秒內 ${within}/10`);
    if (broken) {
      const { event } = await show(11, broken);
      assert.equal(event.state, 'failed', session.logs());
      assert.match(event.message, /無法/);
      console.log(`${title} 無效 JSON：${event.message}`);
    }

    session.send({ op: 'close' });
    await session.finished();
    assert.deepEqual(await readdir(runtime), []);
    console.log(`${title}：程序群組與暫存使用者目錄均已清空`);
    return within;
  } finally {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    try { await session?.cleanup(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

if (!process.argv[2]) {
  process.stderr.write('用法：node runners/godot-preview/bench.mjs <地形範例專案目錄>\n');
  process.exitCode = 1;
} else {
  const terrain = await realpath(resolve(process.argv[2]));
  const results = [
    await benchmark({ title: '色票', source: swatch, scene: 'main.tscn', target: 'target.png', original: [240, 210, 20], importOnSwap: true, verify: swatchColor,
      candidates: (_, workspace) => ({ picks: [{ file: join(workspace, 'red.png'), color: [232, 20, 30] }, { file: join(workspace, 'green.png'), color: [25, 220, 45] }] }) }),
    await benchmark({ title: '地形', source: terrain, scene: 'wc3/wc3_view.tscn', target: manifest, original: '雪地', importOnSwap: false, verify: terrainColor, candidates: terrainCandidates }),
  ];
  if (results.some(within => within < 9)) process.exitCode = 1;
}
