import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as decisions from './model-settings.mjs';
import * as assistant from '../pi-assistant/model-settings.mjs';
import { PROVIDERS, SourceUrlError, WriteConflictError, localBase, lockedAtomicWrite, normalizeSourceUrl, parseHttpUrl } from '../shared/model-settings.mjs';

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'repograph-model-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('plugin-local helpers match the shared source', () => {
  const canonical = readFileSync(new URL('../shared/model-settings.mjs', import.meta.url));
  for (const runner of ['decisions', 'pi-assistant']) {
    assert.deepEqual(readFileSync(new URL(`../${runner}/model-settings-shared.mjs`, import.meta.url)), canonical,
      `${runner} helper drifted; run node runners/shared/sync.mjs`);
  }
});

test('provider metadata keeps both runners on the same endpoints', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(PROVIDERS).map(([kind, row]) => [kind, [row.base, row.key]])), {
    ollama: ['http://127.0.0.1:11434/v1', 'none'],
    openrouter: ['https://openrouter.ai/api/v1', 'required'],
    openai: ['https://api.openai.com/v1', 'required'],
    google: ['https://generativelanguage.googleapis.com/v1beta/openai', 'required'],
    compatible: [undefined, 'optional'],
  });
});

test('source URL validation normalizes accepted addresses and rejects unsafe input', () => {
  assert.equal(normalizeSourceUrl('HTTPS://EXAMPLE.COM:443/v1///?model=a'), 'https://example.com/v1?model=a');
  assert.equal(normalizeSourceUrl('http://[::1]:8080/'), 'http://[::1]:8080');
  assert.equal(parseHttpUrl('https://example.com/path').pathname, '/path');
  for (const value of [null, '', 'example.com', 'ftp://example.com', 'http://user:password@example.com',
    'http://example.com/#fragment', 'http://example.com/path with space', 'http://example.com/\u0000', `http://example.com/${'a'.repeat(513)}`]) {
    assert.throws(() => normalizeSourceUrl(value), SourceUrlError, String(value));
  }
  assert.throws(() => parseHttpUrl('bad'), error => error instanceof SourceUrlError && error.message === 'url');
  assert.throws(() => parseHttpUrl('http://user@example.com'), error => error instanceof SourceUrlError && error.message === 'urlCredentials');
});

test('runners retain their own invalid URL error mappings', async t => {
  const root = temporary(t);
  const dfile = join(root, 'decisions.json'), pfile = join(root, 'assistant.json');
  const dsettings = decisions.readSettings(dfile), psettings = assistant.readSettings(pfile);
  for (const base of ['not-a-url', 'ftp://example.com', 'http://name:secret@example.com', 'http://example.com/#fragment']) {
    await assert.rejects(decisions.saveConfig(dsettings, { add_source: { kind: 'compatible', base } }),
      error => error instanceof decisions.ToolError && error.message === 'invalid_request');
    assert.throws(() => assistant.saveConfig(psettings, { add_source: { kind: 'compatible', base } }),
      error => error instanceof assistant.ToolError && error.message === 'invalid_request');
  }
  writeFileSync(dfile, JSON.stringify({ sources: [{ id: 'compatible', kind: 'compatible' }] }));
  assert.throws(() => decisions.readSettings(dfile), error => error instanceof decisions.ToolError && error.message === 'invalid_request');
  writeFileSync(pfile, JSON.stringify({ sources: [{ id: 'compatible', kind: 'compatible', base: 'ftp://example.com' }] }));
  assert.throws(() => assistant.readSettings(pfile), error => error instanceof assistant.ToolError && error.message === 'invalid_config');
  assert.throws(() => decisions.httpUrl('not-a-url', 'provider'), error => !(error instanceof decisions.ToolError) && error.message.includes('provider'));
  assert.throws(() => decisions.httpUrl('http://user@example.com', 'provider'), error => !(error instanceof decisions.ToolError) && error.message.includes('provider'));
});

test('local sources include loopback, private networks, and mapped IPv6 addresses', () => {
  const local = [
    'http://localhost', 'http://LOCALHOST.', 'http://printer.local', 'http://[::1]',
    'http://127.0.0.1', 'http://127.31.22.7', 'http://10.0.0.1', 'http://172.16.0.1',
    'http://172.31.255.255', 'http://192.168.1.1', 'http://169.254.1.2',
    'http://[fc00::1]', 'http://[fdff::1]', 'http://[fe80::1]', 'http://[febf::1]',
    'http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]', 'http://[::ffff:10.1.2.3]',
    'http://[::ffff:172.16.0.1]', 'http://[::ffff:172.31.2.3]', 'http://[::ffff:192.168.1.2]',
    'http://[::ffff:169.254.1.2]',
  ];
  const remote = [
    'https://example.com', 'http://localhost.example.com', 'http://128.0.0.1', 'http://11.0.0.1',
    'http://172.15.255.255', 'http://172.32.0.1', 'http://192.169.1.1', 'http://169.255.1.1',
    'http://[2001:db8::1]', 'http://[fec0::1]', 'http://[::ffff:8.8.8.8]', 'http://[::ffff:172.32.0.1]',
  ];
  for (const base of local) assert.equal(localBase(base), true, base);
  for (const base of remote) assert.equal(localBase(base), false, base);
});

test('locked atomic writes compare first, use private temporary files, and clean up', t => {
  const root = temporary(t), dir = join(root, 'settings'), file = join(dir, 'models.json');
  const events = [];
  const result = lockedAtomicWrite({
    file, expected: null, prefix: '.model-',
    prepare: () => {
      assert.equal(existsSync(`${file}.lock`), true);
      assert.equal(existsSync(file), false);
      events.push('prepare');
      return { text: 'first\n', result: 'saved' };
    },
    beforeRename: ({ tmp, current, result }) => {
      events.push('before');
      assert.equal(current, null);
      assert.equal(result, 'saved');
      assert.equal(existsSync(file), false);
      assert.equal(readFileSync(join(tmp, 'next'), 'utf8'), 'first\n');
      if (process.platform !== 'win32') {
        assert.equal(statSync(dir).mode & 0o777, 0o700);
        assert.equal(statSync(`${file}.lock`).mode & 0o777, 0o700);
        assert.equal(statSync(tmp).mode & 0o777, 0o700);
        assert.equal(statSync(join(tmp, 'next')).mode & 0o777, 0o600);
      }
    },
    afterRename: result => {
      events.push('after');
      assert.equal(readFileSync(file, 'utf8'), 'first\n');
      assert.equal(existsSync(`${file}.lock`), true);
      return result;
    },
  });
  assert.equal(result, 'saved');
  assert.deepEqual(events, ['prepare', 'before', 'after']);
  assert.deepEqual(readdirSync(dir), ['models.json']);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);

  let prepared = false;
  assert.throws(() => lockedAtomicWrite({ file, expected: null, prefix: '.model-',
    prepare: () => { prepared = true; return { text: 'wrong' }; } }), WriteConflictError);
  assert.equal(prepared, false);
  assert.equal(readFileSync(file, 'utf8'), 'first\n');
  assert.deepEqual(readdirSync(dir), ['models.json']);

  mkdirSync(`${file}.lock`);
  assert.throws(() => lockedAtomicWrite({ file, expected: 'first\n', prefix: '.model-',
    prepare: () => { prepared = true; return { text: 'wrong' }; } }), WriteConflictError);
  assert.equal(prepared, false);
  assert.equal(existsSync(`${file}.lock`), true);
  assert.equal(readFileSync(file, 'utf8'), 'first\n');
  rmSync(`${file}.lock`, { recursive: true });

  const failure = new Error('before rename failed');
  let caught;
  assert.throws(() => lockedAtomicWrite({ file, expected: 'first\n', prefix: '.model-',
    prepare: () => ({ text: 'second\n' }), beforeRename: () => { throw failure; }, onError: error => { caught = error; } }),
  error => error === failure);
  assert.equal(caught, failure);
  assert.equal(readFileSync(file, 'utf8'), 'first\n');
  assert.deepEqual(readdirSync(dir), ['models.json']);

  lockedAtomicWrite({ file, expected: 'first\n', prefix: '.model-', prepare: () => ({ text: 'second\n' }) });
  assert.equal(readFileSync(file, 'utf8'), 'second\n');
  assert.deepEqual(readdirSync(dir), ['models.json']);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('both runners map stale snapshots, lock contention, and storage errors', async t => {
  const dir = temporary(t);
  for (const [name, runner, change] of [
    ['decisions', decisions, { model_order: [] }],
    ['pi-assistant', assistant, { thinking: 'low' }],
  ]) {
    const file = join(dir, name, 'settings.json');
    const original = runner.readSettings(file);
    await runner.saveConfig(original, change);
    const written = readFileSync(file, 'utf8');
    const check = code => error => error instanceof runner.ToolError && error.message === code;
    await assert.rejects(async () => runner.saveConfig(original, change), check('conflict'), name);
    assert.equal(readFileSync(file, 'utf8'), written);
    mkdirSync(`${file}.lock`);
    const current = runner.readSettings(file);
    await assert.rejects(async () => runner.saveConfig(current, change), check('conflict'), name);
    assert.equal(existsSync(`${file}.lock`), true);
    rmSync(`${file}.lock`, { recursive: true });
    const blocker = join(dir, `${name}-not-a-directory`);
    writeFileSync(blocker, 'block');
    await assert.rejects(async () => runner.saveConfig({ ...current, file: join(blocker, 'settings.json'), text: null }, change), check('storage'), name);
    assert.equal(readFileSync(file, 'utf8'), written);
  }
});

test('decisions retains backups and rolls back new or replaced keys on write failure', async t => {
  const root = temporary(t);
  for (const existing of [false, true]) {
    const dir = join(root, existing ? 'replace' : 'new'), file = join(dir, 'decisions.json');
    const keyFile = join(dir, 'source-keys', 'openai.key');
    const originalKey = existing ? keyFile : join(dir, 'old.env');
    mkdirSync(dirname(originalKey), { recursive: true });
    const oldKey = 'OPENAI_API_KEY=old-private-key\n';
    writeFileSync(originalKey, oldKey, { mode: 0o600 });
    const original = JSON.stringify({ providers: [{ api: 'openai', model: 'model', key_file: originalKey, base: 'http://localhost:8080/v1' }] });
    writeFileSync(file, original);
    mkdirSync(`${file}.before-settings`);
    const settings = decisions.readSettings(file);
    const change = { update_source: { id: 'openai', key: 'new-private-key' } };
    await assert.rejects(decisions.saveConfig(settings, change), error => error instanceof decisions.ToolError && error.message === 'storage');
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.equal(readFileSync(originalKey, 'utf8'), oldKey);
    assert.equal(existsSync(keyFile), existing);
    assert.equal(existsSync(`${file}.lock`), false);
    assert.equal(readdirSync(dir).some(name => name.startsWith('.decisions-')), false);
    assert.equal(readdirSync(dirname(keyFile)).some(name => name.startsWith('.key-')), false);
    rmSync(`${file}.before-settings`, { recursive: true });
    const saved = await decisions.saveConfig(settings, change);
    assert.equal(saved.sources[0].key_status, 'configured');
    assert.equal(JSON.stringify(saved).includes('new-private-key'), false);
    assert.equal(readFileSync(`${file}.before-settings`, 'utf8'), original);
    assert.equal(readFileSync(keyFile, 'utf8'), 'REPOGRAPH_MODEL_KEY="new-private-key"\n');
    if (process.platform !== 'win32') assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  }
});

test('both runners treat mapped loopback as local and the assistant treats its models as free', async t => {
  const root = temporary(t), base = 'http://[::ffff:127.0.0.1]:8080/v1';
  const dfile = join(root, 'decisions.json'), pfile = join(root, 'assistant.json');
  const dresult = await decisions.saveConfig(decisions.readSettings(dfile), { add_source: { kind: 'openai', base } });
  const presult = assistant.saveConfig(assistant.readSettings(pfile), { add_source: { kind: 'openai', base } });
  for (const result of [dresult, presult]) {
    assert.equal(result.sources[0].local, true);
    assert.equal(result.sources[0].key_status, 'not_needed');
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'local-model' }] }));
  try {
    const result = await assistant.models(assistant.readSettings(pfile), 'openai');
    assert.equal(result.status, 'complete');
    assert.equal(result.models[0].is_free, true);
    assert.equal(result.models[0].note, null);
  } finally { globalThis.fetch = originalFetch; }
});

test('each settings module runs after its plugin is copied to an isolated directory', async t => {
  const root = temporary(t);
  for (const [runner, change] of [['decisions', { model_order: [] }], ['pi-assistant', { thinking: 'low' }]]) {
    const dest = join(root, `installed-${runner}`);
    mkdirSync(dest);
    for (const name of ['model-settings.mjs', 'model-settings-shared.mjs', 'i18n.mjs']) {
      copyFileSync(new URL(`../${runner}/${name}`, import.meta.url), join(dest, name));
    }
    const isolated = await import(pathToFileURL(join(dest, 'model-settings.mjs')).href);
    const file = join(root, `settings-${runner}.json`);
    const saved = await isolated.saveConfig(isolated.readSettings(file), change);
    assert.equal(saved.source_presets.length, 5);
    assert.equal(existsSync(file), true);
  }
});
