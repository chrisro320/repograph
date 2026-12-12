const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const maxBytes = 8 * 1024 * 1024;

function validText(text) {
  return typeof text === 'string' && text.length > 0 && Buffer.byteLength(text) <= maxBytes &&
    text.isWellFormed() && !text.includes('\0');
}

function writeText(clipboard, text) {
  if (!validText(text)) return false;
  clipboard.writeText(text);
  return clipboard.readText() === text;
}

async function projectFiles({ profile, server }, paths, current) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 10000) return null;
  const files = new Map();
  let bytes = 0;
  for (const key of paths) {
    if (!validText(key) || /^[a-z]:/i.test(key) || key.includes('\\') ||
        key.split('/').some(part => !part || part === '.' || part === '..')) return null;
    const file = path.join(profile.root, key);
    bytes += Buffer.byteLength(file);
    if (bytes > maxBytes) return null;
    files.set(key, file);
  }
  const entries = [...files];
  const signal = AbortSignal.timeout(30000);
  for (let i = 0; i < entries.length; i += 8) {
    if (!current()) return null;
    const checked = await Promise.all(entries.slice(i, i + 8).map(async ([key, file]) => {
      const url = new URL('/api/file', server.origin);
      url.searchParams.set('path', key);
      const response = await fetch(url, { method: 'HEAD', redirect: 'error', signal });
      return response.ok && await fs.realpath(file) === file && (await fs.lstat(file)).isFile();
    }));
    if (!checked.every(Boolean)) return null;
  }
  return [...files.values()];
}

const finder = `
ObjC.import('AppKit')
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const paths = $.NSJSONSerialization.JSONObjectWithDataOptionsError(input, 0, null)
  const urls = $.NSMutableArray.array
  for (let i = 0; i < paths.count; i++) urls.addObject($.NSURL.fileURLWithPath(paths.objectAtIndex(i)))
  const board = $.NSPasteboard.generalPasteboard
  board.clearContents
  if (!board.writeObjects(urls)) return 'failed'
  const items = board.pasteboardItems
  if (items.count !== paths.count) return 'failed'
  for (let i = 0; i < paths.count; i++) {
    const url = items.objectAtIndex(i).stringForType('public.file-url')
    if (!$.NSURL.URLWithString(url).isEqual(urls.objectAtIndex(i))) return 'failed'
  }
  return 'copied'
}`;

const explorer = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$inputStream = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$files = [Collections.Specialized.StringCollection]::new()
$files.AddRange([string[]](ConvertFrom-Json -InputObject $inputStream.ReadToEnd()))
[Windows.Forms.Clipboard]::SetFileDropList($files)
$actual = [Windows.Forms.Clipboard]::GetFileDropList()
if ($actual.Count -ne $files.Count) { exit 1 }
for ($i = 0; $i -lt $files.Count; $i++) {
  if (![string]::Equals($files[$i], $actual[$i])) { exit 1 }
}
[Console]::Write('copied')`;

function writeFiles(clipboard, files, platform = process.platform, run = execFile) {
  if (platform === 'linux') {
    const data = Buffer.from(files.map(file => pathToFileURL(file).href + '\r\n').join(''));
    clipboard.writeBuffer('text/uri-list', data);
    return clipboard.readBuffer('text/uri-list').equals(data);
  }
  if (platform !== 'darwin' && platform !== 'win32') return false;
  const [program, args] = platform === 'darwin'
    ? ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', finder]]
    : [path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', explorer]];
  return new Promise(resolve => {
    const child = run(program, args, { windowsHide: true, timeout: 10000 }, (error, stdout) => {
      resolve(!error && stdout.trim() === 'copied');
    });
    child.stdin.on('error', () => resolve(false));
    child.stdin.end(JSON.stringify(files));
  });
}

module.exports = { projectFiles, writeFiles, writeText };
