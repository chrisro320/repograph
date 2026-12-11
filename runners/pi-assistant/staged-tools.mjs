import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync,
  read, readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const FILE_LIMIT = 1024 * 1024;
const IMAGE_LIMIT = 20 * 1024 * 1024;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const READ_LINES = 200;
const READ_CHARS = 24_000;
const SEARCH_ENTRIES = 1_000;
const SEARCH_BYTES = 4 * FILE_LIMIT;
const SEARCH_FILE = 128 * 1024;
const SEARCH_MATCHES = 40;
const LIST_ENTRIES = 200;
const NO_FOLLOW = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const DIRECTORY = NO_FOLLOW | constants.O_DIRECTORY;
const PEM = /^\uFEFF?[ \t]*-----BEGIN /m;
const KEY = /PRIVATE KEY(?: BLOCK)?-----/;
const KEY_HEADER = /^\uFEFF?[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/m;
const forbidden = new Set(['.git', '.repograph']);
const decoder = new TextDecoder('utf-8', { fatal: true });
const readChunk = promisify(read);
const windows = process.platform === 'win32';
const fdPaths = process.platform === 'linux' && process.env.REPOGRAPH_PI_DIRECT !== '1';

export function projectPath(root, input, allowRoot = false) {
  if (typeof input !== 'string' || /[\\\x00-\x1f\x7f]/.test(input) || input.split('/').includes('..')) {
    throw new Error('Use a project path without parent traversal or control characters.');
  }
  if (windows && input.split('/').some(part => /[<>:"|?*]|[ .]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part) && part !== '.')) {
    throw new Error('Use a regular Windows project path.');
  }
  const path = relative(root, resolve(root, input)).split(sep).join('/');
  if (path === '..' || path.startsWith('../') || isAbsolute(path) || path.split('/').some(part => forbidden.has(windows ? part.toLowerCase() : part))) {
    throw new Error('This path is outside the accessible project.');
  }
  if (!path && !allowRoot) throw new Error('Specify a project file.');
  return path;
}

const at = (fd, name = '') => `/proc/self/fd/${fd}${name ? `/${name}` : ''}`;

function inDirectory(root, parts, visit, create = false) {
  if (!fdPaths) {
    const base = realpathSync(root);
    let current = root;
    const checked = [];
    for (const part of parts) {
      current = join(current, part);
      checked.push(part);
      if (create) {
        try { mkdirSync(current, { mode: 0o700 }); }
        catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
      if (!lstatSync(current).isDirectory() || relative(join(base, ...checked), realpathSync(current))) {
        throw new Error('Expected a real project directory.');
      }
    }
    return visit(name => name ? join(current, name) : current);
  }
  let fd = openSync(root, DIRECTORY);
  try {
    for (const part of parts) {
      const name = at(fd, part);
      if (create) {
        try { mkdirSync(name, { mode: 0o700 }); }
        catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
      const next = openSync(name, DIRECTORY);
      closeSync(fd);
      fd = next;
    }
    return visit(name => at(fd, name));
  } finally {
    closeSync(fd);
  }
}

function openFile(root, path) {
  const parts = path.split('/');
  const name = parts.pop();
  try {
    return inDirectory(root, parts, entry => {
      const path = entry(name);
      const before = fdPaths ? null : lstatSync(path, { bigint: true });
      if (before && !before.isFile()) throw new Error('Not a regular project file.');
      const fd = openSync(path, NO_FOLLOW);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) throw new Error('Not a regular project file.');
        if (before) {
          const after = fstatSync(fd, { bigint: true });
          if (before.dev !== after.dev || before.ino !== after.ino || relative(join(realpathSync(root), ...parts, name), realpathSync(path))) {
            throw new Error('Project file was replaced or is not inside the project.');
          }
        }
        return { fd, size: stat.size };
      } catch (err) {
        closeSync(fd);
        throw err;
      }
    });
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function withFile(root, path, visit) {
  const file = openFile(root, path);
  if (!file) return null;
  try { return visit(file.fd, file.size); }
  finally { closeSync(file.fd); }
}

export function citedFile(root, input) {
  try {
    const path = projectPath(root, input);
    return withFile(root, path, () => path);
  } catch {
    return null;
  }
}

function readBytes(fd, limit, statSize) {
  if (statSize > limit) throw new Error(`File exceeds ${limit} bytes.`);
  const buf = Buffer.allocUnsafe(Math.min(statSize + 1, limit + 1));
  let count = 0;
  while (count < buf.length) {
    const n = readSync(fd, buf, count, buf.length - count, null);
    if (!n) return buf.subarray(0, count);
    count += n;
  }
  throw new Error('File grew while reading; try reading it again.');
}

function assertPublic(text) {
  if (KEY_HEADER.test(text) || (PEM.test(text) && KEY.test(text))) {
    throw new Error('Private-key files are not accessible.');
  }
}

function textOf(bytes) {
  if (bytes.includes(0)) throw new Error('This is not a UTF-8 text file.');
  const text = decoder.decode(bytes);
  assertPublic(text);
  return text;
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const gif = bytes.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new Error('Only PNG, JPEG, WebP and GIF project images can be viewed directly. Ask the user to attach the file so RepoGraph can send a preview.');
}

async function fingerprint(fd, signal) {
  const hash = createHash('sha256');
  const buf = Buffer.allocUnsafe(256 * 1024);
  let tail = '';
  let pem = false;
  let first = true;
  for (;;) {
    signal?.throwIfAborted();
    const { bytesRead } = await readChunk(fd, buf);
    if (!bytesRead) break;
    const block = buf.subarray(0, bytesRead);
    if (first || pem) {
      const text = tail + block.toString('utf8');
      if (first) {
        assertPublic(text);
        pem = PEM.test(text);
      } else if (KEY.test(text)) {
        throw new Error('Private-key files are not accessible.');
      }
      tail = text.slice(-32);
      first = false;
    }
    hash.update(block);
  }
  return hash.digest('hex');
}

function withStageParent(stageDir, path, create, visit) {
  const parts = path.split('/');
  const name = parts.pop();
  return inDirectory(stageDir, parts, entry => visit(entry(name), entry), create);
}

function stageWrite(stageDir, path, content) {
  if (Buffer.byteLength(content) > FILE_LIMIT) throw new Error(`Content exceeds ${FILE_LIMIT} bytes.`);
  assertPublic(content);
  withStageParent(stageDir, path, true, (dest, entry) => {
    const tmp = entry(`.repograph-stage-${randomUUID()}`);
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try { writeFileSync(fd, content); }
      finally { closeSync(fd); }
      renameSync(tmp, dest);
    } catch (err) {
      unlinkSync(tmp);
      throw err;
    }
  });
  return join(stageDir, path);
}

function toolResult(text, details = {}) {
  return { content: [{ type: 'text', text }], details };
}

function visible(entry) {
  return !forbidden.has(windows ? entry.name.toLowerCase() : entry.name) && !/[\\\x00-\x1f\x7f\uFFFD]/.test(entry.name)
    && (entry.isDirectory() || entry.isFile());
}

function list(root, path) {
  return inDirectory(root, path ? path.split('/') : [], entryPath => {
    const dir = opendirSync(entryPath());
    try {
      const entries = [];
      let scanned = 0;
      let entry;
      while ((entry = dir.readSync())) {
        if (++scanned > SEARCH_ENTRIES || entries.length >= LIST_ENTRIES) {
          entries.push('[Directory listing truncated]');
          break;
        }
        if (visible(entry)) entries.push(entry.name + (entry.isDirectory() ? '/' : ''));
      }
      return toolResult(entries.join('\n') || '(no accessible entries)');
    } finally {
      dir.closeSync();
    }
  });
}

function search(root, path, query, turn, signal) {
  const results = [];
  const links = [];
  let remainingEntries = SEARCH_ENTRIES;
  let remainingBytes = SEARCH_BYTES;
  let limited = false;
  const pending = [path];
  while (pending.length && !limited) {
    const current = pending.pop();
    inDirectory(root, current ? current.split('/') : [], entryPath => {
      const dir = opendirSync(entryPath());
      try {
        let entry;
        while ((entry = dir.readSync())) {
          signal?.throwIfAborted();
          if (!remainingEntries-- || results.length >= SEARCH_MATCHES) {
            limited = true;
            return;
          }
          if (!visible(entry)) continue;
          const child = current ? `${current}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            pending.push(child);
          } else if (!turn.privatePaths.has(child)) {
            withFile(root, child, (file, size) => {
              if (size > SEARCH_FILE) return;
              if (size > remainingBytes) {
                limited = true;
                return;
              }
              remainingBytes -= size;
              let bytes;
              let text;
              try {
                bytes = readBytes(file, SEARCH_FILE, size);
                text = textOf(bytes);
              } catch {
                return;
              }
              let firstMatch = true;
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                const column = lines[i].indexOf(query);
                if (column === -1) continue;
                if (results.length === SEARCH_MATCHES) {
                  limited = true;
                  break;
                }
                if (firstMatch) {
                  turn.hashes.set(child, createHash('sha256').update(bytes).digest('hex'));
                  firstMatch = false;
                }
                const start = Math.max(0, column - 60);
                results.push(`${child}:${i + 1}: ${start ? '…' : ''}${lines[i].slice(start, start + 300)}${lines[i].length > start + 300 ? '…' : ''}`);
                links.push({ path: child, line: i + 1 });
              }
            });
            if (limited) return;
          }
        }
      } finally {
        dir.closeSync();
      }
    });
  }
  if (limited) results.push('[Search limit reached; narrow the directory or query]');
  return toolResult(results.join('\n') || '(no matches in searched text files)', { links });
}

const str = { type: 'string' };
const line = { type: 'integer', minimum: 1 };

export default function stagedTools(pi) {
  const root = process.env.REPOGRAPH_ASSISTANT_PROJECT_ROOT;
  let turn;
  pi.on('before_agent_start', () => {
    turn = undefined;
    const { stageDir, privatePaths } = JSON.parse(readFileSync(process.env.REPOGRAPH_ASSISTANT_TURN_FILE, 'utf8'));
    turn = { stageDir, privatePaths: new Set(privatePaths), hashes: new Map(), staged: new Set() };
  });

  function register(name, description, properties, required, execute) {
    pi.registerTool({
      name, label: name, description, executionMode: 'sequential',
      parameters: { type: 'object', properties, required, additionalProperties: false },
      async execute(_id, args, signal, _onUpdate, ctx) {
        if (!turn) throw new Error('No assistant turn is active.');
        signal?.throwIfAborted();
        return execute(args, signal, ctx);
      },
    });
  }

  function publicPath(input) {
    const path = projectPath(root, input);
    if (turn.privatePaths.has(path)) throw new Error('Private-key files are not accessible.');
    return path;
  }

  register('read_file', 'Read a UTF-8 project file up to 1 MiB. Lines are 1-based and inclusive. Returns at most 200 lines or 24,000 characters.',
    { path: str, start_line: line, end_line: line }, ['path'], ({ path: input, start_line = 1, end_line }) => {
      const path = publicPath(input);
      if (end_line !== undefined && end_line < start_line) throw new Error('end_line must not precede start_line.');
      const result = withFile(root, path, (fd, size) => {
        const bytes = readBytes(fd, FILE_LIMIT, size);
        const lines = textOf(bytes).split(/\r?\n/);
        if (lines.at(-1) === '') lines.pop();
        const last = Math.min(lines.length, end_line ?? Infinity, start_line + READ_LINES - 1);
        if (last < start_line && !(lines.length === 0 && start_line === 1)) throw new Error('start_line is beyond the end of the file.');
        const selected = [];
        let used = 0;
        let i = start_line - 1;
        for (; i < last; i++) {
          const prefix = `${i + 1}: `;
          const available = READ_CHARS - used - prefix.length - 1;
          if (available <= 0) break;
          selected.push(prefix + lines[i].slice(0, available));
          if (lines[i].length > available) break;
          used += prefix.length + lines[i].length + 1;
        }
        if (i < Math.min(lines.length, end_line ?? Infinity)) selected.push('[Read truncated; request another line range if needed]');
        turn.hashes.set(path, createHash('sha256').update(bytes).digest('hex'));
        return toolResult(`${path}\n${selected.join('\n') || '(empty file)'}`, { links: [{ path, ...(lines.length ? { line: start_line } : {}) }] });
      });
      if (!result) throw new Error('Project file does not exist.');
      return result;
    });

  register('view_image', 'View a PNG, JPEG, WebP or GIF project image up to 20 MiB.', { path: str }, ['path'],
    ({ path: input }, _signal, ctx) => {
      const path = publicPath(input);
      const result = withFile(root, path, (fd, size) => {
        const bytes = readBytes(fd, IMAGE_LIMIT, size);
        const mimeType = imageType(bytes);
        if (!ctx.model?.input?.includes('image')) throw new Error('The current model cannot view images.');
        if (bytes.includes('-----BEGIN ')) assertPublic(bytes.toString('latin1'));
        turn.hashes.set(path, createHash('sha256').update(bytes).digest('hex'));
        return { content: [{ type: 'text', text: path }, { type: 'image', data: bytes.toString('base64'), mimeType }],
          details: { links: [{ path }] } };
      });
      if (!result) throw new Error('Project file does not exist.');
      return result;
    });

  register('list_directory', 'List at most 200 entries in a project directory. Omit path for the project root.',
    { path: str }, [], ({ path = '.' }) => list(root, projectPath(root, path, true)));

  register('search_text', 'Search recursively for a case-sensitive literal. Returns at most 40 matches; skips files over 128 KiB and uses a fixed scan budget.',
    { query: { ...str, minLength: 1, maxLength: 256 }, path: str }, ['query'], ({ path = '.', query }, signal) =>
      search(root, projectPath(root, path, true), query, turn, signal));

  function proposal(op, path, sha, stagedFile) {
    return toolResult(`Proposed ${op}: ${path}. The project has not changed.`, {
      operation: { op, target_path: path, expected_from_sha: sha, staged_file: stagedFile, sidecars: [], derived_from: null },
    });
  }

  async function original(path, signal) {
    const file = openFile(root, path);
    try {
      if (turn.hashes.has(path)) return turn.hashes.get(path);
      return file ? await fingerprint(file.fd, signal) : null;
    } finally {
      if (file) closeSync(file.fd);
    }
  }

  register('propose_write', 'Stage UTF-8 content (up to 1 MiB) for a new or existing project file. Supply the complete new file, not a diff. Does not modify the project.',
    { path: str, content: str }, ['path', 'content'], async ({ path: input, content }, signal) => {
      const path = publicPath(input);
      const sha = await original(path, signal);
      signal?.throwIfAborted();
      const staged = stageWrite(turn.stageDir, path, content);
      turn.hashes.set(path, sha);
      turn.staged.add(path);
      return proposal(sha === null ? 'create' : 'replace', path, sha, staged);
    });

  register('propose_delete', 'Propose moving an existing project file to the trash. Does not modify the project.',
    { path: str }, ['path'], async ({ path: input }, signal) => {
      const path = publicPath(input);
      const sha = await original(path, signal);
      signal?.throwIfAborted();
      if (sha === null) throw new Error('Project file does not exist.');
      if (turn.staged.has(path)) {
        withStageParent(turn.stageDir, path, false, dest => unlinkSync(dest));
        turn.staged.delete(path);
      }
      turn.hashes.set(path, sha);
      return proposal('delete_to_trash', path, sha, null);
    });
}
