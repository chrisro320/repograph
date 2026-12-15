import type { AssistantLink, AssistantRecord, AssistantTopic, ContextFocus } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { missing, nodes } from './files';
import { graphMethods } from './graph';
import { graphDemo, mockAssistant } from './graphFixtures';
import { delay } from './jobs';

type Topic = { item: AssistantTopic; records: AssistantRecord[]; images: Map<string, string> };
const retention = 24 * 60 * 60 * 1000;
const topics = new Map<string, Topic>();
const deletedTopics = new Map<string, { topic: Topic; deletedAt: number }>();
const cancelledDeletions = new Map<string, number>();
const sessions = new Map<string, { topic: Topic; active?: AbortController }>();
const now = () => Math.floor(Date.now() / 1000);
const knownTopic = (id: string) => topics.get(id) ?? missing(id);

function operationLive(operation: string, at: number) {
  if (!/^[0-9a-f]{12}7[0-9a-f]{19}$/.test(operation)) return false;
  const age = at - Number.parseInt(operation.slice(0, 12), 16);
  return age >= 0 && age < retention;
}

function expireDeleted(at: number) {
  for (const [key, entry] of deletedTopics) {
    const cancelled = cancelledDeletions.get(key);
    if (at - entry.deletedAt >= retention && (cancelled === undefined || at - cancelled >= retention)) deletedTopics.delete(key);
  }
  for (const [key, cancelled] of cancelledDeletions) {
    if (at - cancelled >= retention && !operationLive(key.slice(key.lastIndexOf(':') + 1), at)) cancelledDeletions.delete(key);
  }
}
const demoAnswer = [
  '從畫面看，建議先分三步處理，避免一次改太多：',
  '1. **先確認失效連結的來源**：把清單依來源檔排序，數量最多的幾個檔案通常是同一個原因造成的，例如資料夾改名後沒有更新引用路徑。',
  '2. **抽查幾筆「找不到」的路徑**：打開來源檔對照第 X 行，看是檔案真的被移動或刪除、引用路徑寫錯，還是掃描範圍造成的誤報。確認原因後，再決定要修路徑、恢復檔案，或調整掃描設定；先不要批次刪除。',
  '3. **另外處理未提交的變更**：下方的「108 檔未提交」表示 Git 工作樹有變更或未追蹤檔案，和失效連結是兩件事；點進去確認內容，別直接全部提交。',
  '如果你把數量最多的來源檔與幾筆「找不到」的路徑貼給我，我可以幫你判斷是實際斷鏈還是同一類誤報，以及下一步怎麼修。',
  '補充：處理完一批後重新掃描一次，清單會依新的結果更新；已修好的項目會自動消失，不需要手動標記。',
].join('\n\n');

async function evidence(focus: ContextFocus): Promise<{ text: string; links: AssistantLink[] }> {
  switch (focus.kind) {
    case 'impact': {
      const result = await graphMethods.impact(focus.path);
      const links = [result.direct, result.second].flatMap(hop => hop.groups.flatMap(group => group.items.map(item => ({ path: item.path, line: item.lines[0]?.line }))));
      return { text: '影響範圍：' + result.direct.files + ' 個檔案直接引用，另有 ' + result.second.files + ' 個檔案可能間接受影響。', links };
    }
    case 'rule': {
      const graph = await graphMethods.modules();
      const rule = graph.rules.find(rule => rule.id === focus.id);
      const rows = graph.violations.items.filter(row => row.rule === focus.id);
      return { text: (rule?.label ?? '邊界規則') + '：列出 ' + rows.length + ' 處違規位置。', links: rows.map(row => ({ path: row.from, line: row.line })) };
    }
    case 'module': {
      const graph = await graphMethods.modules({ docs: true });
      const node = graph.nodes.find(node => node.id === focus.id);
      const related = node ? graph : await graphMethods.modules({ scope: focus.id, docs: true });
      const rows = related.edges.filter(edge => !node || edge.from === node.id || edge.to === node.id);
      const links = await Promise.all((node?.paths ?? related.nodes.filter(item => !item.context).flatMap(item => item.paths)).slice(0, 8)
        .map(path => graphMethods.impact(path).then(impact => impact.direct.groups.flatMap(group => group.items.map(item => ({ path: item.path, line: item.lines[0]?.line }))))));
      return { text: (node?.label ?? focus.id) + '：圖上共有 ' + rows.length + ' 個引用方向。', links: links.flat() };
    }
    case 'drift': {
      const report = await graphMethods.drift(focus.path);
      const doc = report.docs[0];
      return { text: doc ? doc.title + '：有 ' + doc.findings.length + ' 處提醒；標為「可能」的項目仍要核對原文。' : '這份文件目前沒有待確認的提醒。',
        links: doc?.findings.map(finding => ({ path: doc.path, line: finding.line })) ?? [] };
    }
  }
}

export const graphAssistantMethods: Pick<Client, 'openAssistant' | 'assistantTurn' | 'cancelAssistant' | 'closeAssistant' | 'assistantTopics' | 'createAssistantTopic' | 'renameAssistantTopic' | 'deleteAssistantTopic' | 'restoreAssistantTopic' | 'assistantMessages' | 'uploadAssistantImage' | 'assistantImageUrl'> = {
  openAssistant: async (plugin, { revision, topic }) => {
    if (!graphDemo || plugin !== mockAssistant.plugin || revision !== mockAssistant.revision) return missing(plugin);
    const id = crypto.randomUUID();
    sessions.set(id, { topic: knownTopic(topic) });
    return { session_id: id, label: mockAssistant.label };
  },
  assistantTurn: async (id, input, emit, signal) => {
    const session = sessions.get(id);
    if (!session) throw new RequestError(410, 'not_found', '示範助理的連線已結束。');
    const cancel = new AbortController();
    session.active = cancel;
    const stop = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal;
    const { topic } = session;
    topic.item.title ||= input.text.slice(0, 48);
    topic.item.updated = now();
    topic.records.push({ role: 'user', text: input.text, paths: input.paths, images: input.images, at: now() });
    emit({ event: 'status', data: { text: '整理專案裡的檢查結果…' } });
    try {
      const gathered = await Promise.all((input.focus ?? []).slice(0, 4).map(async focus => {
        try { return await evidence(focus); }
        catch (error) { if (error instanceof RequestError && error.status === 404) return null; throw error; }
      }));
      await delay(280, stop);
      const available = gathered.filter(item => item !== null);
      const sample = available.length ? [] : [...nodes.keys()].slice(0, 9).map((path, n) => ({ path, line: n % 3 ? 10 * n + 1 : undefined }));
      const links = [...new Map([...available.flatMap(item => item.links), ...sample, ...input.paths.filter(path => nodes.has(path)).map(path => ({ path, line: undefined }))]
        .map(link => [JSON.stringify([link.path, link.line]), link])).values()].slice(0, 12);
      const text = available.length ? '這是示範專案目前的檢查結果：\n\n' + available.map(item => '- ' + item.text).join('\n') : demoAnswer;
      emit({ event: 'status', data: { text: '正在搜尋專案文字。' } });
      for (let at = 0; at < links.length; at += 4) {
        await delay(240, stop);
        emit({ event: 'evidence_links', data: { links: links.slice(at, at + 4) } });
      }
      for (let at = 0; at < text.length; at += 7) {
        await delay(45, stop);
        emit({ event: 'text_delta', data: { text: text.slice(at, at + 7) } });
      }
      topic.records.push({ role: 'assistant', text, links, proposals: [], error: null, cancelled: false, incomplete: false, at: now() });
      emit({ event: 'turn_done', data: { cancelled: false, incomplete: false } });
    } catch (failure) {
      if (!stop.aborted) throw failure;
      topic.records.push({ role: 'assistant', text: '', links: [], proposals: [], error: null, cancelled: true, incomplete: false, at: now() });
      emit({ event: 'turn_done', data: { cancelled: true, incomplete: false } });
    } finally { session.active = undefined; }
  },
  cancelAssistant: async id => { sessions.get(id)?.active?.abort(); return { session_id: id }; },
  closeAssistant: async id => { sessions.get(id)?.active?.abort(); return { session_id: id, closed: sessions.delete(id) }; },
  assistantTopics: async signal => {
    signal?.throwIfAborted();
    expireDeleted(Date.now());
    return [...topics.values()].map(topic => ({ ...topic.item })).sort((a, b) => b.updated - a.updated);
  },
  createAssistantTopic: async ({ plugin }) => {
    if (!graphDemo || plugin !== mockAssistant.plugin) return missing(plugin);
    const id = crypto.randomUUID();
    const item = { id, plugin, title: '', created: now(), updated: now() };
    topics.set(id, { item, records: [], images: new Map() });
    return { ...item };
  },
  renameAssistantTopic: async (id, { title }) => {
    const { item } = knownTopic(id);
    item.title = title.trim();
    item.updated = now();
    return { ...item };
  },
  deleteAssistantTopic: async (id, operation) => {
    const key = `${id}:${operation}`;
    if (cancelledDeletions.has(key)) return { id, deleted: false };
    if (!operationLive(operation, Date.now())) return missing(id);
    const topic = knownTopic(id);
    deletedTopics.set(key, { topic, deletedAt: Date.now() });
    topics.delete(id);
    for (const [sessionId, session] of sessions) {
      if (session.topic !== topic) continue;
      session.active?.abort();
      sessions.delete(sessionId);
    }
    return { id, deleted: true };
  },
  restoreAssistantTopic: async (id, operation) => {
    const key = `${id}:${operation}`;
    const entry = deletedTopics.get(key);
    if (!entry && !topics.has(id)) return missing(id);
    if (entry && topics.has(id)) return missing(id);
    const at = Date.now();
    if (entry || (!cancelledDeletions.has(key) && operationLive(operation, at))) cancelledDeletions.set(key, at);
    if (entry) {
      topics.set(id, entry.topic);
      deletedTopics.delete(key);
    }
    return { id, restored: true };
  },
  assistantMessages: async (id, signal) => { signal?.throwIfAborted(); return structuredClone(knownTopic(id).records); },
  uploadAssistantImage: async (id, { data }) => {
    const name = crypto.randomUUID();
    knownTopic(id).images.set(name, data.startsWith('data:') ? data : 'data:image/png;base64,' + data);
    return { name };
  },
  assistantImageUrl: (id, name) => knownTopic(id).images.get(name) ?? '',
};
