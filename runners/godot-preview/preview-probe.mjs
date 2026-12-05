import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const runner = fileURLToPath(new URL('./preview.mjs', import.meta.url));

function groupProcesses(pgid) {
  const result = spawnSync('ps', ['-eo', 'pid=,ppid=,pgid=,stat=,comm='], { encoding: 'utf8', timeout: 1000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout.trim().split('\n').map(line => line.trim().split(/\s+/)).filter(fields => Number(fields[2]) === pgid);
}

export function start(env) {
  const child = spawn(process.execPath, [runner, 'session'], { cwd: '/', env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const events = new EventEmitter();
  const messages = [];
  const timestamps = new WeakMap();
  let logs = '';
  let exit;
  child.stderr.setEncoding('utf8').on('data', data => { logs = (logs + data).slice(-32_768); });
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    const message = JSON.parse(line);
    timestamps.set(message, performance.now());
    messages.push(message);
    events.emit('update');
  });
  child.once('close', (code, signal) => {
    exit = { code, signal };
    events.emit('update');
  });
  return {
    child,
    messages,
    timestamps,
    logs: () => logs,
    send: input => child.stdin.write(`${JSON.stringify(input)}\n`),
    finished: async () => {
      while (!exit) await once(events, 'update', { signal: AbortSignal.timeout(5000) }).catch(error => { throw new Error(logs, { cause: error }); });
      assert.deepEqual(exit, { code: 0, signal: null }, logs);
      assert.deepEqual(groupProcesses(child.pid), []);
    },
    event: async (trial, states, timeoutMs = 22_000) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      for (;;) {
        const received = messages.find(event => (event.trial === trial && states.includes(event.state)) || event.state === 'fatal');
        if (received) return received;
        assert.equal(exit, undefined, logs);
        await once(events, 'update', { signal: timeout }).catch(error => { throw new Error(logs, { cause: error }); });
      }
    },
    cleanup: async () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      if (!exit) await once(events, 'update', { signal: AbortSignal.timeout(5000) });
    },
  };
}

export function rgb(file, width = 1, height = 1) {
  const frame = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${width}:${height}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-threads', '1', '-'], { timeout: 3000 });
  assert.equal(frame.status, 0, frame.stderr?.toString() || frame.error?.message);
  assert.equal(frame.stdout.length, width * height * 3);
  return frame.stdout;
}
