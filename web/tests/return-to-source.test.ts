import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readPlace, trackPlace } from '../src/app/readingPlace';
import { SourceContext, SourceLink } from '../src/shared/SourceLink';
import { plainClick, returnToSource, watchHistory } from '../src/shared/sourceHistory';
import type { SourceEntry } from '../src/shared/sourceHistory';

const shelf = '#/docs?shelf=reference&page=2';
const a = '#/docs?path=guide.md&shelf=reference&page=2';
const b = '#/docs?path=links.md';
const c = '#/tree?path=src.ts&line=22';

function session(t: TestContext, start = shelf) {
  const win = new Window({ url: `https://example.test/${start}` });
  const doc = win.document;
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  const bindings = { window: win, document: doc, Element: win.Element, CSS: win.CSS, AbortController: win.AbortController,
    MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver };
  Object.assign(globalThis, bindings);
  let entry: SourceEntry;
  const watcher = watchHistory('/project', next => { entry = next; });
  t.after(async () => {
    watcher.stop();
    for (const key of Object.keys(bindings)) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.close();
  });
  const root = doc.createElement('main') as unknown as HTMLElement;
  document.body.append(root);
  return { win, root, watcher, get entry() { return entry; },
    push(hash: string) {
      win.history.pushState(null, '', hash);
      win.dispatchEvent(new win.PopStateEvent('popstate'));
      win.dispatchEvent(new win.HashChangeEvent('hashchange'));
    },
    async step(forward = false) {
      const { promise, resolve } = Promise.withResolvers<void>();
      win.addEventListener('popstate', () => resolve(), { once: true });
      if (forward) win.history.forward();
      else assert.equal(returnToSource(entry), true);
      await promise;
    },
  };
}

test('native entries restore shelf → A → B → C stepwise, including forward and a new branch', async t => {
  const page = session(t);
  page.watcher.save({ top: 550, left: 0, panes: [], open: [] });
  page.push(a);
  page.watcher.save({ top: 1710, left: 0, panes: [], open: [] });
  page.push(b);
  page.watcher.save({ top: 230, left: 0, panes: [], open: [] });
  page.push(c);
  assert.equal(page.entry.source?.hash, b);
  await page.step();
  assert.equal(page.entry.place?.top, 230);
  assert.equal(page.entry.source?.hash, a);
  await page.step();
  assert.equal(page.entry.place?.top, 1710);
  assert.equal(page.entry.source?.hash, shelf);
  await page.step();
  assert.equal(page.entry.place?.top, 550);
  assert.equal(page.entry.source, undefined);
  await page.step(true);
  assert.equal(page.entry.hash, a);
  page.push(`${a}&heading=usage`);
  assert.equal(page.entry.source?.hash, a);
  await page.step();
  assert.equal(page.entry.place?.top, 1710);
});

test('evidence, units, media and inbox links return through their complete source hashes', async t => {
  const chain = ['#/hygiene?section=broken&selected=guide.md&page=3', a, '#/units?type=place&id=bay',
    '#/assets?path=bay.png', c, '#/inbox?queue=docs&path=notes.md&round=suggestion', b];
  const page = session(t, chain[0]);
  for (const target of chain.slice(1)) page.push(target);
  for (const source of chain.slice(0, -1).reverse()) {
    assert.equal(page.entry.source?.hash, source);
    await page.step();
    assert.equal(page.entry.hash, source);
  }
});

test('an ordinary anchor uses native hash navigation and records the clicked file, shelf query and filter', async t => {
  const page = session(t, '#/docs');
  const { root, win, watcher } = page;
  root.innerHTML = `<form class="doc-search"><input value="travel"></form><label class="doc-only-settled"><input checked></label><a href="${a}&q=travel">Read</a>`;
  const stop = trackPlace(root, page.entry.hash, undefined, watcher.save);
  root.querySelector('a')!.click();
  await win.happyDOM.waitUntilComplete();
  stop();
  assert.equal(page.entry.hash, `${a}&q=travel`);
  assert.equal(page.entry.source?.overlay, 'shelf');
  await page.step();
  assert.equal(page.entry.place?.focus?.href, `${a}&q=travel`);
  assert.deepEqual(page.entry.place?.shelf, { text: 'travel', settled: true, focused: false });
});

test('direct opens use the parent, identical lists deduplicate and cross-file links keep a distinct parent', t => {
  const page = session(t, a);
  const links = () => renderToStaticMarkup(createElement(SourceContext.Provider, { value: page.entry },
    createElement(SourceLink, { parent: { href: '#/docs?page=2&shelf=reference', label: 'Reference' } })));
  assert.equal(returnToSource(page.entry), false);
  assert.match(links(), /source-parent/);
  page.push(shelf);
  page.push(a);
  assert.doesNotMatch(links(), /source-parent/);
  page.push(b);
  assert.match(links(), /guide\.md/);
  assert.match(links(), /source-parent/);
  const other = watchHistory('/another', current => {
    assert.equal(current.hash, '#/overview');
    assert.equal(current.source, undefined);
    assert.equal(current.place, undefined);
  });
  assert.equal(returnToSource(page.entry), false);
  other.stop();
});

test('review replacement retains the document, stale entries and modified clicks do not take over navigation', async t => {
  const page = session(t, a);
  page.push('#/assets?quick=one.png');
  const stale = page.entry;
  page.win.history.replaceState(null, '', '#/assets?quick=two.png');
  page.win.dispatchEvent(new page.win.HashChangeEvent('hashchange'));
  assert.equal(page.entry.source?.hash, a);
  page.win.history.replaceState(page.win.history.state, '', '#/assets?quick=three.png');
  page.win.dispatchEvent(new page.win.HashChangeEvent('hashchange'));
  assert.equal(page.entry.source?.hash, a);
  assert.equal(returnToSource(stale), false);
  for (const modifier of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey']) {
    assert.equal(plainClick(new page.win.MouseEvent('click', { [modifier]: true })), false);
  }
  assert.equal(plainClick(new page.win.MouseEvent('click', { button: 1 })), false);
  await page.step();
  assert.equal(page.entry.hash, a);
});

test('restoration waits for async references, expands details, and restores the duplicate that was clicked', async t => {
  const { win, root } = session(t, c);
  const panel = `<aside class="panel" data-source-tab="impact"><div class="panel-content"><a href="${a}">first</a><details open><summary>Direct</summary><a href="${a}">second</a></details></div></aside>`;
  root.innerHTML = panel;
  const scroller = root.querySelector<HTMLElement>('.panel-content')!;
  scroller.scrollTop = 237;
  scroller.scrollLeft = 26;
  const place = readPlace(root, root.querySelector('details a'));
  assert.equal(place.tab, 'impact');
  assert.equal(place.focus?.index, 1);
  root.innerHTML = '';
  const stop = trackPlace(root, c, place, () => {});
  const { promise, resolve } = Promise.withResolvers<void>();
  win.requestAnimationFrame(() => resolve());
  await promise;
  root.innerHTML = panel.replace('details open', 'details');
  await win.happyDOM.waitUntilComplete();
  stop();
  assert.equal(root.querySelector('details')?.open, true);
  assert.equal(root.querySelector('.panel-content')?.scrollTop, 237);
  assert.equal(root.querySelector('.panel-content')?.scrollLeft, 26);
  assert.equal(document.activeElement?.textContent, 'second');
});

test('search, assistant and review carry their own source context, without serializing conversation text', t => {
  const { root, push, watcher, win } = session(t, a);
  root.innerHTML = `<dialog><div class="project-search-input"><input value="road"></div><label class="search-settled"><input checked></label><div class="project-search-results"><a role="option" href="${b}">Result</a></div></dialog>`;
  const result = root.querySelector('a')!;
  const place = readPlace(root, result);
  assert.deepEqual(place.search, { text: 'road', settled: true, active: 0, top: 0 });
  watcher.save(place);
  push(b);
  assert.equal(win.history.state.repograph.source.overlay, 'search');
  root.innerHTML = `<aside id="assistant-drawer"><div class="assistant-log">private<a href="${c}">Link</a></div></aside>`;
  watcher.save(readPlace(root, root.querySelector('a')));
  push(c);
  assert.equal(win.history.state.repograph.source.overlay, 'assistant');
  assert.doesNotMatch(JSON.stringify(win.history.state), /private/);
  root.innerHTML = `<div class="bench-info"><details open><summary>References</summary><ul class="ref-list"><li><a href="${b}">Link</a></li></ul></details></div>`;
  root.querySelector('.bench-info')!.scrollTop = 600;
  const review = readPlace(root, root.querySelector('a'));
  assert.deepEqual(review.panes, [['.bench-info', 0, 600, 0]]);
  assert.equal(review.refs?.primary, 1);
});

test('a link records horizontal diagram and table scroll, and restoration yields to new user input', async t => {
  const { win, root, watcher } = session(t, a);
  root.innerHTML = `<div class="markdown-table-scroll"></div><div class="markdown-mermaid-scroll"></div><a href="${b}">link</a>`;
  root.querySelector('.markdown-table-scroll')!.scrollLeft = 151;
  root.querySelector('.markdown-mermaid-scroll')!.scrollLeft = 390;
  const link = root.querySelector('a')!;
  link.addEventListener('click', event => event.preventDefault());
  const stop = trackPlace(root, a, undefined, watcher.save);
  link.click();
  const saved = win.history.state.repograph.place;
  stop();
  assert.deepEqual(saved.panes.map((pane: number[]) => pane[3]), [151, 390]);
  root.querySelector('.markdown-mermaid-scroll')!.scrollLeft = 0;
  const returning = trackPlace(root, a, saved, watcher.save);
  win.dispatchEvent(new win.WheelEvent('wheel'));
  await win.happyDOM.waitUntilComplete();
  returning();
  assert.equal(root.querySelector('.markdown-mermaid-scroll')?.scrollLeft, 0);
});

test('desktop history checks the previous native key before returning, and sidebar reopens never invent a file source', t => {
  const page = session(t, a);
  const { win, root } = page;
  page.watcher.stop();
  const entries = [{ url: win.location.href, key: 'guide' }];
  const navigation = Object.assign(new win.EventTarget(), { currentEntry: { key: 'guide', index: 0 }, entries: () => entries });
  Object.defineProperty(win, 'navigation', { value: navigation });
  let active: SourceEntry;
  const watcher = watchHistory('/project', next => { active = next; });
  function navigate(hash: string, key: string) {
    navigation.dispatchEvent(Object.assign(new win.Event('navigate'), { hashChange: true, navigationType: 'push' }));
    entries.push({ url: new URL(hash, win.location.href).href, key });
    navigation.currentEntry = { key, index: entries.length - 1 };
    page.push(hash);
  }
  navigate(c, 'code');
  assert.equal(active!.source?.hash, a);
  entries[0].key = 'unexpected';
  assert.equal(returnToSource(active!), false);
  root.innerHTML = `<aside class="app-sidebar"><a href="${b}">Documents</a></aside>`;
  root.querySelector('a')!.addEventListener('click', event => event.preventDefault());
  root.querySelector('a')!.click();
  navigate(b, 'document');
  assert.equal(active!.source, undefined);
  watcher.stop();
});
