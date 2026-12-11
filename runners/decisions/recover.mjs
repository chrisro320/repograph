import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { legacySuggestionReason, reasonCode, reasonText, setLocale, text as localized } from './i18n.mjs';

const text = s => typeof s === 'string' && s.trim().length > 0;
const probability = n => Number.isFinite(n) && n >= 0 && n <= 1;

async function currentHash(repo, path) {
  if (!text(path) || path.includes('\\') || path.includes('\0') || path.split('/').some(p => !p || p === '.' || p === '..')) return null;
  try {
    const file = realpathSync(join(repo, path));
    const rel = relative(repo, file);
    if (rel === '..' || rel.startsWith(`..${sep}`)) return null;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e.code)) return null;
    throw e;
  }
}

function canRestore(row, first, meta) {
  if (!meta || !first || !text(row.suggestion_at) || row.suggestion_at !== first.at || row.suggested !== first.category) return 'no_original';
  if (!row.sha256 || meta.sha256 !== row.sha256 || first.sha256 !== row.sha256) return 'fingerprint';
  if (meta.second_opinion) return 'has_opinion';
  if (!text(row.provider) || !text(row.model) || !text(row.choice) || row.choice === 'unclear' || !probability(row.confidence)) return 'no_second';
  if (row.outcome === 'accepted') {
    return row.action === 'accept' && row.choice === first.category && !meta.suggestion && meta.category === row.choice && meta.category_source === 'agent' ? null : 'changed_accept';
  }
  const s = meta.suggestion;
  const oldReason = first.category ? 'legacy_disagreement' : 'legacy_no_category';
  if (row.action !== 'submit' || row.choice === first.category || !s || legacySuggestionReason(s.reason, row, first) !== oldReason || s.confidence !== 0.5 || s.by !== `${row.provider}:${row.model}` || s.sha256 !== row.sha256 || s.category !== (first.category ?? row.choice) || !isDeepStrictEqual(s.tags, first.tags) || s.needs_vision !== first.needs_vision) return 'changed_submit';
  return null;
}

async function recover(args) {
  const { values } = parseArgs({ args, options: { catalog: { type: 'string' }, repo: { type: 'string' }, 'dry-run': { type: 'boolean' }, out: { type: 'string' }, lang: { type: 'string' } } });
  setLocale(values.lang ?? process.env.REPOGRAPH_LANG);
  const messages = localized('recovery');
  if (!values.catalog || !values.repo || (values['dry-run'] && values.out)) throw new Error(messages.usage);
  const catalog = JSON.parse(readFileSync(values.catalog));
  const repo = realpathSync(values.repo);
  const dir = dirname(resolve(values.catalog));
  const prefix = `${basename(values.catalog)}.before-judge-`;
  const names = new Set(readdirSync(dir));
  const stamps = new Set();
  for (const name of names) {
    const match = /^judge-applied-(.+)\.jsonl$/.exec(name);
    if (match) stamps.add(match[1]);
    else if (name.startsWith(prefix) && name.endsWith('.json') && !name.startsWith(`${prefix}sets-`) && !name.startsWith(`${prefix}candidates-`)) stamps.add(name.slice(prefix.length, -5));
  }
  console.log(values.out ? messages.startOutput : messages.startPreview);
  let restored = 0;
  let skipped = 0;
  const seen = new Set();
  for (const stamp of [...stamps].sort().reverse()) {
    const backup = `${prefix}${stamp}.json`;
    const log = `judge-applied-${stamp}.jsonl`;
    if (!names.has(log) || !names.has(backup)) { console.log(messages.cannotCheck(stamp, names.has(log) ? messages.missingBackup : messages.missingLog)); continue; }
    const before = JSON.parse(readFileSync(join(dir, backup)));
    for (const line of readFileSync(join(dir, log), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (typeof row.reason === 'string') row.reason = reasonCode(row.reason);
      const meta = catalog.assets[row.path];
      const first = before.assets[row.path]?.suggestion;
      let issue;
      if (row.status !== 'ok' || !['accepted', 'submitted'].includes(row.outcome)) issue = 'not_applied';
      else if (seen.has(row.path)) issue = 'newer_record';
      else {
        seen.add(row.path);
        issue = canRestore(row, first, meta);
        if (!issue && await currentHash(repo, row.path) !== row.sha256) issue = 'changed_asset';
      }
      if (issue) { skipped++; console.log(messages.skipped(JSON.stringify(row.path), reasonText(issue))); continue; }
      const accepted = row.outcome === 'accepted';
      meta.second_opinion = { sha256: row.sha256, suggestion_at: first.at, category: row.choice, provider: row.provider, model: row.model, confidence: row.confidence, reason: null, judged_at: null, ...(accepted && { accepted_first: first }) };
      if (!accepted) meta.suggestion = first;
      restored++;
      console.log(messages.recoverable(JSON.stringify(row.path), first.category ?? messages.noCategory, row.choice, row.provider, row.model, row.confidence, accepted ? messages.accepted : messages.pending));
    }
  }
  console.log(messages.summary(restored, skipped, !stamps.size));
  if (values.out) writeFileSync(values.out, `${JSON.stringify(catalog, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

try { await recover(process.argv.slice(2)); } catch (error) { console.error(localized('recovery').error(error.message)); process.exitCode = 1; }
