import type { DocSummary } from '@contract';

export function findShelfDocs(docs: DocSummary[], term: string, settledOnly = false) {
  const words = term.toLocaleLowerCase().split(/\s+/);
  return docs.filter(doc => {
    if (settledOnly && doc.maturity !== 'settled') return false;
    const searchable = `${doc.title} ${doc.path} ${doc.excerpt}`.toLocaleLowerCase();
    return words.every(word => searchable.includes(word));
  }).sort((a, b) => Number(b.maturity === 'settled') - Number(a.maturity === 'settled') || Number(!!a.replaced_by) - Number(!!b.replaced_by));
}
