import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';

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
  if (!meta || !first || !text(row.suggestion_at) || row.suggestion_at !== first.at || row.suggested !== first.category) return '找不到同一路徑與時間的原建議';
  if (!row.sha256 || meta.sha256 !== row.sha256 || first.sha256 !== row.sha256) return '清冊指紋對不上';
  if (meta.second_opinion) return '已有複核意見';
  if (!text(row.provider) || !text(row.model) || !text(row.choice) || row.choice === 'unclear' || !probability(row.confidence)) return '沒有留下可核對的第二方類別、模型或信心';
  if (row.outcome === 'accepted') {
    return row.action === 'accept' && row.choice === first.category && !meta.suggestion && meta.category === row.choice && meta.category_source === 'agent' ? null : '接受後的分類已變更';
  }
  const s = meta.suggestion;
  const opinion = `決策模型認為是 ${row.choice}（信心 ${row.confidence}）`;
  const oldReason = first.category ? `兩個模型意見不同，保留原建議；${opinion}。原理由：${first.reason ?? ''}` : `原建議未給類別；${opinion}`;
  if (row.action !== 'submit' || row.choice === first.category || !s || s.reason !== oldReason || s.confidence !== 0.5 || s.by !== `${row.provider}:${row.model}` || s.sha256 !== row.sha256 || s.category !== (first.category ?? row.choice) || !isDeepStrictEqual(s.tags, first.tags) || s.needs_vision !== first.needs_vision) return '現在的建議不是該次重送的結果';
  return null;
}

async function recover(args) {
  const { values } = parseArgs({ args, options: { catalog: { type: 'string' }, repo: { type: 'string' }, 'dry-run': { type: 'boolean' }, out: { type: 'string' } } });
  if (!values.catalog || !values.repo || (values['dry-run'] && values.out)) throw new Error('用法：node recover.mjs --catalog 清冊副本 --repo 素材目錄 [--dry-run | --out 新清冊]');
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
  console.log(values.out ? '重建到新清冊，不改來源。' : '預覽，不寫入。');
  let restored = 0;
  let skipped = 0;
  const seen = new Set();
  for (const stamp of [...stamps].sort().reverse()) {
    const backup = `${prefix}${stamp}.json`;
    const log = `judge-applied-${stamp}.jsonl`;
    if (!names.has(log) || !names.has(backup)) { console.log(`無法核對 ${stamp}：缺少${names.has(log) ? '同批備份' : '同批套用紀錄'}`); continue; }
    const before = JSON.parse(readFileSync(join(dir, backup)));
    for (const line of readFileSync(join(dir, log), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      const meta = catalog.assets[row.path];
      const first = before.assets[row.path]?.suggestion;
      let issue;
      if (row.status !== 'ok' || !['accepted', 'submitted'].includes(row.outcome)) issue = '不是成功套用的舊複核';
      else if (seen.has(row.path)) issue = '有更新的套用紀錄';
      else {
        seen.add(row.path);
        issue = canRestore(row, first, meta);
        if (!issue && await currentHash(repo, row.path) !== row.sha256) issue = '素材已換內容或不存在';
      }
      if (issue) { skipped++; console.log(`略過 ${JSON.stringify(row.path)}：${issue}`); continue; }
      const accepted = row.outcome === 'accepted';
      meta.second_opinion = { sha256: row.sha256, suggestion_at: first.at, category: row.choice, provider: row.provider, model: row.model, confidence: row.confidence, reason: null, judged_at: null, ...(accepted && { accepted_first: first }) };
      if (!accepted) meta.suggestion = first;
      restored++;
      console.log(`可還原 ${JSON.stringify(row.path)}：${first.category ?? '未提類別'} ／ ${row.choice}（${row.provider}:${row.model}，${row.confidence}；${accepted ? '維持已接受' : '維持待確認'}）`);
    }
  }
  console.log(`可還原 ${restored} 筆，略過 ${skipped} 筆${stamps.size ? '' : '，找不到備份或套用紀錄'}。舊紀錄沒有第二方理由及單筆判讀時間，無法補回。`);
  if (values.out) writeFileSync(values.out, `${JSON.stringify(catalog, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

try { await recover(process.argv.slice(2)); } catch (error) { console.error(`錯誤：${error.message}`); process.exitCode = 1; }
