import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { startServer } from './server.cjs';

const projectName = '交付測試';
const settledPath = 'docs/settled.md';

function fixture(dir) {
  const home = join(dir, 'home');
  mkdirSync(home);
  Object.assign(process.env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local/state'),
  });
  const root = join(dir, 'project');
  const catalog = join(dir, 'catalog.json');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'repograph.toml'), `[project]\nname = "${projectName}"\n`);
  writeFileSync(join(root, settledPath), '# 定案文件\n');
  writeFileSync(join(root, 'docs/draft.md'), '# 草稿文件\n');
  writeFileSync(join(root, 'README.md'), '# 交付測試\n\n![素材](test.png)\n');
  writeFileSync(join(root, 'test.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOYYSgDAAJKAOYIgA9jAAAAAElFTkSuQmCC', 'base64'));
  writeFileSync(catalog, JSON.stringify({
    version: 2, planned: [], assets: {}, docs: {
      [settledPath]: { maturity: 'settled', maturity_source: 'human', note: '', updated_at: '2026-01-01T00:00:00Z' },
    },
  }));
  return { root, catalog, read_only: true };
}

async function checkDelivery(args) {
  const useBinary = args.length === 2 && args[0] === '--binary' && !!args[1];
  if (!useBinary && !(args.length === 1 && args[0].endsWith('.deb'))) {
    throw new Error('用法：node desktop/check-delivery.mjs <套件.deb> 或 --binary <執行檔>');
  }
  const dir = mkdtempSync(join(tmpdir(), 'repograph-delivery-'));
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error('已中止檢查'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let server;
  try {
    const binary = useBinary ? resolve(args[1]) : join(dir, 'package/opt/Repograph/resources/repograph');
    if (!useBinary) execFileSync('dpkg-deb', ['--extract', resolve(args[0]), join(dir, 'package')]);
    server = await startServer(binary, fixture(dir), controller.signal, useBinary ? undefined : join(dirname(binary), 'extensions'));
    if (server.name !== projectName) throw new Error('未能開啟測試專案');
    console.log('通過：開啟測試專案');

    async function check(label, endpoint, validate) {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]);
        const response = await fetch(server.origin + endpoint, { signal, redirect: 'error' });
        if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
        const result = validate(await response.json());
        console.log(`通過：${label}（${endpoint}）：${result}`);
      } catch (error) {
        console.log(`失敗：${label}（${endpoint}）：${error.message}`);
        process.exitCode = 1;
      }
    }

    await check('版本資訊', '/api/meta', meta => {
      if (!meta.version || !/^[0-9a-f]{7,}$/.test(meta.build_commit)) {
        throw new Error(`版本 ${meta.version ?? '未提供'}；版本識別碼缺失或無效`);
      }
      return `${meta.version} / ${meta.build_commit}`;
    });
    await check('外掛清單', '/api/plugins', plugins => {
      if (!Array.isArray(plugins.installed) || !Array.isArray(plugins.bundled)) throw new Error('未取得外掛清單');
      if (!useBinary && (!plugins.bundled.length || plugins.bundled.some(p => p.status !== 'not_installed'))) throw new Error('找不到尚未安裝的內附外掛');
      return `內附 ${plugins.bundled.length} 項`;
    });
    await check('目前可採用', '/api/docs/shelves', shelves => {
      if (!Array.isArray(shelves.current) || !shelves.current.some(doc => doc.path === settledPath)) {
        throw new Error('未在目前可採用找到定案文件');
      }
      return settledPath;
    });
  } finally {
    await server?.stop();
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  await checkDelivery(process.argv.slice(2));
} catch (error) {
  console.error(`失敗：${error.message}`);
  process.exitCode = 1;
}
