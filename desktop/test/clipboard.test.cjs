const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { projectFiles, writeFiles } = require('../clipboard.cjs');
const { startServer } = require('../server.cjs');

test('only existing project files allowed by the read-only server can be copied together', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repograph-clipboard-')));
  const root = path.join(dir, 'project');
  process.env.XDG_CACHE_HOME = path.join(dir, 'cache');
  let server;
  t.after(async () => { await server?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const names = ["images/ 青山 #%'&+.png", 'large.bin'];
  const originals = names.map(name => path.join(root, name));
  fs.mkdirSync(path.join(root, 'images'), { recursive: true });
  fs.writeFileSync(originals[0], 'source');
  fs.writeFileSync(originals[1], '');
  fs.truncateSync(originals[1], 128 * 1024 * 1024);
  fs.writeFileSync(path.join(root, 'private.pem'), '-----BEGIN PRIVATE KEY-----\nprivate');
  fs.writeFileSync(path.join(dir, 'outside'), 'out');
  if (process.platform !== 'win32') {
    fs.symlinkSync(dir, path.join(root, 'parent'));
    fs.symlinkSync(originals[1], path.join(root, 'alias'));
  }
  const profile = { root, read_only: true };
  server = await startServer(path.join(__dirname, '../../target/debug/repograph'), profile, new AbortController().signal);
  const files = (keys, current = () => true) => projectFiles({ profile, server }, keys, current);
  assert.deepEqual(await files([...names, names[0]]), originals);
  assert.equal(await files(names, () => false), null);
  for (const key of ['missing', 'private.pem', 'images', '../outside', 'parent/outside', 'alias', '/outside', 'C:/outside',
    'C:outside', 'images//a', './large.bin', 'images/../large.bin', 'dir\\a', 'bad\0', '\ud800', '', 1, null]) {
    assert.equal(await files([names[0], key]), null, String(key));
  }
  for (const invalid of [[], null, names[0], Array(10001).fill(names[0])]) assert.equal(await files(invalid), null);
  assert.equal(fs.readFileSync(originals[0], 'utf8'), 'source');
  assert.equal(fs.statSync(originals[1]).size, 128 * 1024 * 1024);
  fs.unlinkSync(originals[1]);
  assert.equal(await files(names), null);
});

test('Linux writes only a CRLF file URI list and checks the readback', () => {
  const paths = [path.resolve('a b/旅#%.png'), path.resolve(' 空白.png')];
  let format, data;
  const clipboard = {
    writeBuffer(type, bytes) { format = type; data = bytes; },
    readBuffer(type) { assert.equal(type, format); return data; },
  };
  assert.equal(writeFiles(clipboard, paths, 'linux'), true);
  assert.equal(format, 'text/uri-list');
  const uris = data.toString().split('\r\n');
  assert.equal(uris.pop(), '');
  assert.deepEqual(uris.map(url => fileURLToPath(url)), paths);
  clipboard.readBuffer = () => Buffer.alloc(0);
  assert.equal(writeFiles(clipboard, paths, 'linux'), false);
  assert.equal(writeFiles(clipboard, paths, 'other'), false);
});

test('Finder and Explorer get file paths on stdin, never as program text, and must confirm the write', async () => {
  for (const platform of ['darwin', 'win32']) {
    const files = ["folder/雪 ' $(x) ` & #.png", 'b.bin'].map(file => platform === 'darwin' ? '/' + file : path.win32.join('C:\\', file));
    const run = (output, error = null) => (program, args, options, done) => {
      assert.equal(options.windowsHide, true);
      assert.equal(options.shell, undefined);
      assert.ok(options.timeout > 0);
      assert.ok(!args.join(' ').includes('雪'));
      if (platform === 'darwin') {
        assert.equal(program, '/usr/bin/osascript');
        assert.match(args.at(-1), /NSPasteboard/);
      } else {
        assert.match(program, /WindowsPowerShell\\v1.0\\powershell.exe$/i);
        assert.ok(args.includes('-STA'));
        assert.match(args.at(-1), /SetFileDropList/);
      }
      return { stdin: { on() {}, end(input) { assert.deepEqual(JSON.parse(input), files); done(error, output); } } };
    };
    assert.equal(await writeFiles(null, files, platform, run('copied\n')), true);
    assert.equal(await writeFiles(null, files, platform, run('failed')), false);
    assert.equal(await writeFiles(null, files, platform, run('copied', new Error('failed'))), false);
  }
});
