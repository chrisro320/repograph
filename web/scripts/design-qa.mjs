import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROUTES = ['overview', 'assets', 'inbox', 'docs', 'tree', 'hygiene', 'cleanup', 'units', 'settings'];
const CONFIGS = [
  { name: 'paper-1440-100', theme: 'paper', width: 1440, height: 900, font: '100%' },
  { name: 'stone-1440-100', theme: 'stone', width: 1440, height: 900, font: '100%' },
  { name: 'paper-640-100', theme: 'paper', width: 640, height: 900, font: '100%' },
  { name: 'stone-1440-150', theme: 'stone', width: 1440, height: 900, font: '150%' },
];
const ALLOWED_ICON_SIZES = [14, 16, 20, 24, 32];

function parseArgs(argv) {
  const options = {
    url: 'http://127.0.0.1:5174',
    baseline: resolve(process.cwd(), 'qa/visual-baseline'),
    update: false,
    maxDiff: 0.01,
    chrome: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    locale: 'zh-TW',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url') options.url = argv[++i];
    else if (arg === '--baseline') options.baseline = resolve(process.cwd(), argv[++i]);
    else if (arg === '--update-baseline') options.update = true;
    else if (arg === '--max-diff') options.maxDiff = Number(argv[++i]);
    else if (arg === '--chrome') options.chrome = argv[++i];
    else if (arg === '--locale') options.locale = argv[++i];
  }
  return options;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function launchChrome(chromeBin) {
  const profile = mkdtempSync(join(tmpdir(), 'repograph-qa-'));
  const proc = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
    let buffer = '';
    const timer = setTimeout(() => rejectUrl(new Error('Timed out waiting for Chrome DevTools')), 15000);
    proc.stderr.on('data', chunk => {
      buffer += chunk.toString();
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolveUrl(match[1]);
      }
    });
    proc.once('exit', code => {
      clearTimeout(timer);
      rejectUrl(new Error(`Chrome exited early with code ${code}`));
    });
  });

  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find(item => item.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolveOpen => ws.addEventListener('open', resolveOpen));

  let seq = 0;
  const pending = new Map();
  let onLoad = null;
  const errors = [];

  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve: res, reject: rej } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) rej(new Error(message.error.message));
      else res(message.result);
    } else if (message.method === 'Page.loadEventFired' && onLoad) {
      const callback = onLoad;
      onLoad = null;
      callback();
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(`exception: ${message.params?.exceptionDetails?.text || 'unknown'}`);
    } else if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
      errors.push(`log: ${message.params.entry.text}`);
    }
  });

  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evalJs = async expression => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
    return reply.result?.value;
  };

  const reload = () => new Promise((res, rej) => {
    onLoad = res;
    send('Page.reload', { ignoreCache: false }).catch(rej);
  });

  const close = async () => {
    ws.close();
    const exited = new Promise(res => proc.once('exit', res));
    proc.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true });
  };

  return { send, evalJs, reload, errors, close };
}

async function comparePngBase64(evalJs, aBase64, bBase64) {
  return evalJs(`(async () => {
    const load = async b64 => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    };
    const [a, b] = await Promise.all([load(${JSON.stringify(aBase64)}), load(${JSON.stringify(bBase64)})]);
    if (a.width !== b.width || a.height !== b.height) return { diffRatio: 1, reason: 'size-mismatch' };
    const canvas = new OffscreenCanvas(a.width, a.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(a, 0, 0);
    const d1 = ctx.getImageData(0, 0, a.width, a.height).data;
    ctx.clearRect(0, 0, a.width, a.height);
    ctx.drawImage(b, 0, 0);
    const d2 = ctx.getImageData(0, 0, b.width, b.height).data;
    let changed = 0;
    const pixels = a.width * a.height;
    for (let i = 0; i < d1.length; i += 4) {
      if (Math.abs(d1[i] - d2[i]) > 12 || Math.abs(d1[i + 1] - d2[i + 1]) > 12 || Math.abs(d1[i + 2] - d2[i + 2]) > 12) changed++;
    }
    return { diffRatio: Number((changed / pixels).toFixed(5)), changed, pixels };
  })()`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  try {
    const ping = await fetch(options.url);
    if (!ping.ok) throw new Error(`HTTP ${ping.status}`);
  } catch (error) {
    console.error(`Design QA server not reachable at ${options.url}: ${error.message}`);
    process.exit(1);
  }

  mkdirSync(options.baseline, { recursive: true });
  const browser = await launchChrome(options.chrome);
  const results = [];
  const failures = [];

  try {
    await browser.send('Page.enable');
    await browser.send('Runtime.enable');
    await browser.send('Log.enable');
    await browser.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__rgQaCls = { total: 0, entries: [] };
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) {
              window.__rgQaCls.total += entry.value;
              window.__rgQaCls.entries.push({
                value: Number(entry.value.toFixed(5)),
                sources: (entry.sources || []).map(source => [String(source.node?.className || source.node?.tagName || 'unknown').slice(0, 40), String(source.node?.textContent || '').trim().slice(0, 40), [source.previousRect, source.currentRect].map(r => r && [r.x, r.y, r.width, r.height].map(Math.round).join(','))].flat().join(' | ')).slice(0, 3),
              });
            }
          }
        }).observe({ type: 'layout-shift', buffered: true });
      `,
    });

    await browser.send('Page.navigate', { url: `${options.url}/#/overview` });
    await wait(600);

    for (const cfg of CONFIGS) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: cfg.width,
        height: cfg.height,
        deviceScaleFactor: 1,
        mobile: false,
      });

      for (const route of ROUTES) {
        browser.errors.length = 0;
        await browser.evalJs(`localStorage.setItem('repograph.theme', ${JSON.stringify(cfg.theme)}); localStorage.setItem('repograph.locale', ${JSON.stringify(options.locale)}); location.hash = ${JSON.stringify(`#/${route}`)};`);
        await browser.reload();
        for (let i = 0; i < 200; i++) {
          const settled = await browser.evalJs(`document.fonts.status === 'loaded' && !document.querySelector('.skeleton, .scan-progress') && !!document.querySelector('main')`);
          if (settled) break;
          await wait(75);
        }
        if (cfg.font !== '100%') {
          await browser.evalJs(`document.documentElement.style.fontSize = ${JSON.stringify(cfg.font)}`);
          await wait(120);
          await browser.evalJs(`window.__rgQaCls = { total: 0, entries: [] }`);
        }
        await wait(220);

        const metrics = await browser.evalJs(`(() => {
          const allowed = new Set(${JSON.stringify(ALLOWED_ICON_SIZES)});
          const icons = [...document.querySelectorAll('svg.lucide')].map(svg => Number(svg.getAttribute('width'))).filter(Boolean);
          return {
            cls: Number((window.__rgQaCls?.total || 0).toFixed(5)),
            shifts: (window.__rgQaCls?.entries || []).slice(0, 3),
            overflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            iconCount: icons.length,
            offScaleIcons: icons.filter(size => !allowed.has(size)),
          };
        })()`);

        const shot = await browser.send('Page.captureScreenshot', { format: 'png' });
        const shotFile = join(options.baseline, `${options.locale === 'zh-TW' ? '' : `${options.locale}--`}${cfg.name}--${route}.png`);
        let visual = { status: 'updated', diffRatio: 0 };

        if (options.update || !existsSync(shotFile)) {
          writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
        } else {
          const baselineBase64 = readFileSync(shotFile).toString('base64');
          const diff = await comparePngBase64(browser.evalJs, baselineBase64, shot.data);
          visual = { status: diff.diffRatio <= options.maxDiff ? 'pass' : 'fail', ...diff };
        }

        const cellErrors = [...browser.errors];
        const cell = { config: cfg.name, route, ...metrics, errors: cellErrors, visual };
        results.push(cell);

        if (metrics.cls > 0 || metrics.overflowX > 1 || metrics.offScaleIcons.length > 0 || cellErrors.length > 0 || visual.status === 'fail') {
          failures.push(cell);
        }
      }
    }
  } finally {
    await browser.close();
  }

  const summary = {
    checked: results.length,
    passed: results.length - failures.length,
    failed: failures.length,
    maxCls: Math.max(...results.map(item => item.cls)),
    maxOverflowX: Math.max(...results.map(item => item.overflowX)),
    maxDiffRatio: Math.max(...results.map(item => item.visual.diffRatio ?? 0)),
    baseline: options.baseline,
    results,
  };
  const report = join(tmpdir(), 'repograph-design-qa.json');
  writeFileSync(report, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({
    checked: summary.checked,
    passed: summary.passed,
    failed: summary.failed,
    maxCls: summary.maxCls,
    maxOverflowX: summary.maxOverflowX,
    maxDiffRatio: summary.maxDiffRatio,
    report,
    failures,
  }, null, 2));
  if (failures.length > 0) process.exit(1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
