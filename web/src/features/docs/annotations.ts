import type { Definition, Nodes, Parent, PhrasingContent, Root } from 'mdast';
import type { DocDetail, Ref } from '@contract';
import type { MarkdownAnnotations } from '../../shared/MarkdownPreview';

function brokenMark(ref: Ref): PhrasingContent {
  return { type: 'strong', data: { hName: 'small', hProperties: { className: ['doc-broken-mark'], title: `第 ${ref.line} 行：${ref.raw}` } },
    children: [{ type: 'text', value: '斷鏈' }] };
}

export function docAnnotations({ markdown: text, path, headings, links }: DocDetail): MarkdownAnnotations {
  return { referenceOf(node) {
    const index = node?.properties.dataDocRef;
    return typeof index === 'number' ? links[index] : undefined;
  }, plugin: () => (root: Root) => {
    const headingAt = new Map(headings.map(h => [h.line, h]));
    const definitions = new Map<string, Definition>();
    function collectDefinitions(parent: Parent) {
      for (const node of parent.children) {
        if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
        else if ('children' in node) collectDefinitions(node);
      }
    }
    collectDefinitions(root);

    // unist offsets and the API's 1-based columns both count UTF-16 code units.
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const byLine = new Map<number, number[]>();
    for (const [index, ref] of links.entries()) {
      if (ref.from !== path || !ref.raw || (!ref.broken && ref.kind !== 'md_link' && ref.kind !== 'md_image')) continue;
      if (ref.line < 1 || ref.line > starts.length || ref.col < 1) continue;
      const row = byLine.get(ref.line);
      if (row) row.push(index); else byLine.set(ref.line, [index]);
    }
    for (const row of byLine.values()) row.sort((a, b) => links[a].col - links[b].col);

    function* inside(node: Nodes) {
      const pos = node.position;
      if (!pos || pos.start.offset === undefined || pos.end.offset === undefined) return;
      for (let line = pos.start.line; line <= pos.end.line; line++) {
        const row = byLine.get(line);
        if (!row) continue;
        for (const index of row) {
          const ref = links[index];
          const offset = starts[line - 1] + ref.col - 1;
          if (offset >= pos.start.offset && offset < pos.end.offset) yield { ref, index, offset };
        }
      }
    }

    function annotate(parent: Parent) {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i];
        if (node.type === 'heading') {
          const h = headingAt.get(node.position?.start.line ?? 0);
          if (h && h.level === node.depth) {
            node.data ??= {};
            node.data.hProperties = { ...node.data.hProperties, id: `doc-heading-${h.slug}` };
          }
        } else if (node.type === 'link' || node.type === 'image' || node.type === 'linkReference' || node.type === 'imageReference') {
          // Reference links render at their use, but the API reports the position of their definition.
          const definition = 'identifier' in node ? definitions.get(node.identifier) : undefined;
          const source = definition ?? node;
          const kind = node.type === 'image' || node.type === 'imageReference' ? 'md_image' : 'md_link';
          for (const { ref, index, offset } of inside(source)) {
            if (ref.kind !== kind && !(definition && (ref.kind === 'md_image' || ref.kind === 'md_link'))) continue;
            if (!text.startsWith(ref.raw, offset) && (!('url' in source) || source.url !== ref.raw)) continue;
            node.data ??= {};
            node.data.hProperties = { ...node.data.hProperties, dataDocRef: index };
            if (ref.broken) parent.children.splice(++i, 0, brokenMark(ref));
            break;
          }
        } else if (node.type === 'text' || node.type === 'inlineCode') {
          let cursor = 0;
          let sourceStart: number | undefined;
          const parts: PhrasingContent[] = [];
          for (const { ref, offset } of inside(node)) {
            if (!ref.broken || ref.kind === 'md_link' || ref.kind === 'md_image' || !text.startsWith(ref.raw, offset)) continue;
            if (sourceStart === undefined) {
              const start = node.position!.start.offset!;
              const prefix = text.slice(start, node.position!.end.offset).indexOf(node.value);
              sourceStart = prefix < 0 ? -1 : start + prefix;
            }
            // Markdown escapes can change the visible text. Only fall back to a unique match.
            const at = sourceStart >= 0 ? offset - sourceStart : node.value.indexOf(ref.raw);
            if (at < cursor || !node.value.startsWith(ref.raw, at) || (sourceStart < 0 && at !== node.value.lastIndexOf(ref.raw))) continue;
            const end = at + ref.raw.length;
            parts.push({ type: node.type, value: node.value.slice(cursor, end) }, brokenMark(ref));
            cursor = end;
          }
          if (parts.length) {
            if (cursor < node.value.length) parts.push({ type: node.type, value: node.value.slice(cursor) });
            parent.children.splice(i, 1, ...parts);
            i += parts.length - 1;
          }
        }
        if ('children' in node) annotate(node);
      }
    }
    annotate(root);
  } };
}
