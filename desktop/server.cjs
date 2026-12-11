const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { getLocale, t } = require('./i18n.cjs');

const children = new Set();

function serverEnvironment(bundledExtensions, language = getLocale(), executable = process.execPath, parentEnv = process.env) {
  return { ...parentEnv, REPOGRAPH_BUNDLED_EXTENSIONS: bundledExtensions, REPOGRAPH_NODE: executable,
    REPOGRAPH_NODE_ELECTRON: '1', REPOGRAPH_LANG: language };
}

async function startServer(binary, target, cancellation, bundledExtensions) {
  cancellation.throwIfAborted();
  const args = ['serve', target.root, '--no-open', '--single-project', '--port', '0'];
  if (target.config) args.push('--config', target.config);
  if (target.catalog) args.push('--catalog', target.catalog);
  if (target.read_only) args.push('--read-only');
  if (target.judge_plugin) args.push('--judge', target.judge_plugin);
  const env = serverEnvironment(bundledExtensions);
  const child = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let diagnostic = '';
  child.on('error', err => { diagnostic = err.message; });
  child.stderr.setEncoding('utf8').on('data', text => {
    diagnostic = (diagnostic + text).slice(-4096);
    process.stderr.write(text);
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  let stopping;
  function stop() {
    if (!stopping) stopping = (async () => {
      if (!children.has(stop)) return;
      child.kill(process.platform === 'win32' ? 'SIGKILL' : 'SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await closed; } finally { clearTimeout(deadline); }
    })();
    return stopping;
  }
  children.add(stop);
  closed.then(() => children.delete(stop));

  const lines = createInterface({ input: child.stdout });
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error(t('serverTimeout'))), 60_000);
  const signal = AbortSignal.any([controller.signal, cancellation]);
  try {
    const origin = await Promise.race([
      new Promise(resolve => lines.once('line', resolve)),
      closed.then(() => { throw new Error(diagnostic.trim() || t('serverEnded')); }),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ]);
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error(t('serverInvalidOrigin'));
    const get = async (path, label) => {
      const response = await fetch(origin + path, { signal, redirect: 'error' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(t('serverResponseError', { label, detail: body?.error?.message ?? `HTTP ${response.status}` }));
      }
      return response;
    };
    const meta = await (await get('/api/meta', t('serverReadMeta'))).json();
    const catalog = await get('/api/catalog/planned', t('serverReadCatalog'));
    await catalog.body.cancel();
    return { origin, name: meta.project_name, closed, stop, get alive() { return child.exitCode === null && child.signalCode === null; } };
  } catch (err) {
    await stop();
    cancellation.throwIfAborted();
    throw new Error(t('serverStartError', { detail: err.message }));
  } finally {
    clearTimeout(deadline);
    lines.close();
  }
}

function stopAllServers() { return Promise.all(Array.from(children, stop => stop())); }
module.exports = { startServer, stopAllServers, serverEnvironment };
