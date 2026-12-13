import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';

export const PROVIDERS = {
  ollama: { label: 'Ollama', base: 'http://127.0.0.1:11434/v1', key: 'none' },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: 'required', keyEnv: 'OPENROUTER_API_KEY', barePrefix: 'sk-or-' },
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', key: 'required', keyEnv: 'OPENAI_API_KEY', barePrefix: 'sk-' },
  google: { label: 'Google AI Studio', base: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'required' },
  compatible: { label: 'OpenAI compatible', key: 'optional' },
};

export class SourceUrlError extends Error {}
export class WriteConflictError extends Error {}

export function parseHttpUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new SourceUrlError('url'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new SourceUrlError('urlCredentials');
  return url;
}

export function normalizeSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 512 || /[\x00-\x20\x7f#]/.test(value)) throw new SourceUrlError('invalid_request');
  const url = parseHttpUrl(value);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

export function localBase(base) {
  const host = new URL(base).hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '[::1]' || /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/i.test(host)) return true;
  const mapped = /^\[::ffff:([\da-f]{1,4}):[\da-f]{1,4}\]$/i.exec(host);
  if (!mapped && isIP(host) !== 4) return false;
  const [a, b] = mapped ? [parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255] : host.split('.').slice(0, 2).map(Number);
  return a === 127 || a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254;
}

export function lockedAtomicWrite({ file, expected, prefix, prepare, beforeRename, afterRename, onError }) {
  const dir = dirname(file), lock = `${file}.lock`;
  let tmp, locked = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { mkdirSync(lock, { mode: 0o700 }); locked = true; }
    catch (error) { if (error.code === 'EEXIST') throw new WriteConflictError('conflict'); throw error; }
    let current;
    try { current = readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') current = null; else throw error; }
    if (current !== expected) throw new WriteConflictError('conflict');
    const { text, result } = prepare();
    tmp = mkdtempSync(join(dir, prefix));
    const next = join(tmp, 'next');
    writeFileSync(next, text, { mode: 0o600, flag: 'wx' });
    beforeRename?.({ tmp, current, result });
    renameSync(next, file);
    return afterRename ? afterRename(result) : result;
  } catch (error) {
    onError?.(error);
    throw error;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    if (locked) rmSync(lock, { recursive: true, force: true });
  }
}
