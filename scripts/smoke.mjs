import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { workspaceVersion } from './version.mjs';

if (process.argv.length !== 3) throw new Error('Usage: node scripts/smoke.mjs <repograph-binary>');
const binary = resolve(process.argv[2]);
const expected = workspaceVersion();
const temp = mkdtempSync(join(tmpdir(), 'repograph-smoke-'));
const project = join(temp, 'project');
const catalog = join(temp, 'catalog.json');
mkdirSync(project);
writeFileSync(join(project, 'repograph.toml'), '[project]\nname = "Smoke fixture"\n');
writeFileSync(join(project, 'README.md'), '# Smoke fixture\n');
writeFileSync(catalog, JSON.stringify({ version: 2, planned: [], assets: {}, docs: {} }));
const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(temp, 'config'),
  XDG_DATA_HOME: join(temp, 'data'),
  XDG_CACHE_HOME: join(temp, 'cache'),
  XDG_STATE_HOME: join(temp, 'state'),
  APPDATA: join(temp, 'config'),
  LOCALAPPDATA: join(temp, 'cache'),
};
const child = spawn(binary, ['serve', project, '--catalog', catalog, '--read-only', '--single-project', '--no-open', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
let spawnError;
child.on('error', error => { spawnError = error; });
child.stdout.setEncoding('utf8').on('data', text => { stdout = (stdout + text).slice(-8192); });
child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-8192); });
const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
let exited = false;
closed.then(() => { exited = true; });

try {
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (exited) throw new Error(`Server exited before smoke passed: ${JSON.stringify(await closed)}\n${stderr}`);
    const origin = stdout.match(/(?:^|\n)(http:\/\/127\.0\.0\.1:\d+)(?:\r?\n|$)/)?.[1];
    if (origin) {
      try {
        const response = await fetch(`${origin}/api/meta`, { signal: AbortSignal.timeout(2000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const meta = await response.json();
        if (meta.version !== expected) throw new Error(`Expected version ${expected}, received ${JSON.stringify(meta.version)}`);
        if (meta.project_name !== 'Smoke fixture') throw new Error(`Unexpected project name ${JSON.stringify(meta.project_name)}`);
        console.log(`Smoke passed: ${origin}/api/meta version ${meta.version}`);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (error.message.startsWith('Expected version') || error.message.startsWith('Unexpected project name')) throw error;
      }
    }
    await delay(200);
  }
  if (Date.now() >= deadline) throw new Error(`Timed out waiting for /api/meta: ${lastError?.message ?? stderr ?? stdout}`);
} finally {
  if (!exited) {
    child.kill('SIGTERM');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await closed; } finally { clearTimeout(timeout); }
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
