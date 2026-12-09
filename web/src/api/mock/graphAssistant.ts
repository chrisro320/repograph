import type { AssistantLink, AssistantRecord, AssistantTopic, ContextFocus } from '@contract';
import { RequestError } from '../client';
import type { Client } from '../client';
import { missing, nodes } from './files';
import { graphMethods } from './graph';
import { graphDemo, mockAssistant } from './graphFixtures';
import { delay } from './jobs';

type Topic = { item: AssistantTopic; records: AssistantRecord[]; images: Map<string, string> };
const topics = new Map<string, Topic>();
const sessions = new Map<string, { topic: Topic; active?: AbortController }>();
const now = () => Math.floor(Date.now() / 1000);
const knownTopic = (id: string) => topics.get(id) ?? missing(id);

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

export const graphAssistantMethods: Pick<Client, 'openAssistant' | 'assistantTurn' | 'cancelAssistant' | 'closeAssistant' | 'assistantTopics' | 'createAssistantTopic' | 'renameAssistantTopic' | 'deleteAssistantTopic' | 'assistantMessages' | 'uploadAssistantImage' | 'assistantImageUrl'> = {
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
      const links = [...new Map([...available.flatMap(item => item.links), ...input.paths.filter(path => nodes.has(path)).map(path => ({ path, line: undefined }))]
        .map(link => [JSON.stringify([link.path, link.line]), link])).values()].slice(0, 12);
      const text = available.length ? '這是示範專案目前的檢查結果：\n\n' + available.map(item => '- ' + item.text).join('\n')
        : '這是示範助理。從模組圖、影響範圍或文件提醒按「交給助理」，我會列出目前的檢查結果。';
      emit({ event: 'text_delta', data: { text } });
      emit({ event: 'evidence_links', data: { links } });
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
  assistantTopics: async signal => { signal?.throwIfAborted(); return [...topics.values()].map(topic => ({ ...topic.item })).sort((a, b) => b.updated - a.updated); },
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
  deleteAssistantTopic: async id => ({ id, deleted: topics.delete(id) }),
  assistantMessages: async (id, signal) => { signal?.throwIfAborted(); return structuredClone(knownTopic(id).records); },
  uploadAssistantImage: async (id, { data }) => {
    const name = crypto.randomUUID();
    knownTopic(id).images.set(name, data.startsWith('data:') ? data : 'data:image/png;base64,' + data);
    return { name };
  },
  assistantImageUrl: (id, name) => knownTopic(id).images.get(name) ?? '',
};
