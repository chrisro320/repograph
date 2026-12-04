const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

// Includes candidates still starting and retired servers still shutting down.
const children = new Set();

async function startServer(binary, target, cancellation) {
  cancellation.throwIfAborted();
  const args = ['serve', target.root, '--no-open', '--port', '0'];
  if (target.config) args.push('--config', target.config);
  if (target.catalog) args.push('--catalog', target.catalog);
  if (target.read_only) args.push('--read-only');
  if (target.judge) args.push('--judge', target.judge);
  // The CLI binds port 0 itself, then prints the actual URL. Never probe and release a port.
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostic = '';
  child.on('error', err => { diagnostic = err.message; });
  child.stderr.setEncoding('utf8').on('data', text => {
    diagnostic = (diagnostic + text).slice(-4096);
    process.stderr.write(text);
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  async function stop() {
    if (children.has(stop)) {
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await closed; } finally { clearTimeout(deadline); }
    }
  }
  children.add(stop);
  closed.then(() => children.delete(stop));

  const lines = createInterface({ input: child.stdout });
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error('等候本機服務逾時。')), 60_000);
  const signal = AbortSignal.any([controller.signal, cancellation]);
  try {
    const origin = await Promise.race([
      new Promise(resolve => lines.once('line', resolve)),
      closed.then(() => { throw new Error(diagnostic.trim() || '本機服務已結束。'); }),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ]);
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('本機服務未提供有效的連接埠。');
    const get = async (path, label) => {
      const response = await fetch(origin + path, { signal, redirect: 'error' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(`${label}：${body?.error?.message ?? `HTTP ${response.status}`}`);
      }
      return response;
    };
    const meta = await (await get('/api/meta', '無法讀取專案資訊')).json();
    // Unlike /api/meta, this read waits for a published index AND parses the catalog,
    // even in read-only mode. A ready scan alone does not establish that the catalog is usable.
    const catalog = await get('/api/catalog/planned', '無法載入專案索引或清冊');
    await catalog.body.cancel(); // The server has already built the response; we don't need the list.
    return { origin, name: meta.project_name, closed, stop, get alive() { return child.exitCode === null && child.signalCode === null; } };
  } catch (err) {
    await stop();
    cancellation.throwIfAborted();
    throw new Error(`啟動專案服務失敗：${err.message}`);
  } finally {
    clearTimeout(deadline);
    lines.close();
  }
}

function stopAllServers() { return Promise.all(Array.from(children, stop => stop())); }
module.exports = { startServer, stopAllServers };
