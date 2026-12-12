import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Window } from 'happy-dom';
import { expandedSetTarget, isGalleryBackground } from '../src/features/assets/galleryContext';

const win = new Window();
const doc = win.document;
after(() => win.close());

function make(markup: string) {
  const root = doc.createElement('div');
  root.innerHTML = markup;
  return root;
}

test('expanded set targets a member from any child and the set from header, controls, or gaps', () => {
  const root = make('<header><strong>Set</strong><div class="set-hover-actions"><button>More</button></div></header>' +
    '<ul><li><a data-set-hover-member="art/first.png"><span><img /></span></a></li><li><a data-set-hover-member="art/second.png">Second</a></li></ul>');
  const items = [{ path: 'art/first.png' }, { path: 'art/second.png' }];
  assert.deepEqual(expandedSetTarget(root.querySelector('img') as unknown as Element, items), { kind: 'member', item: items[0] });
  assert.deepEqual(expandedSetTarget(root.querySelector('[data-set-hover-member="art/second.png"]') as unknown as Element, items), { kind: 'member', item: items[1] });
  for (const selector of ['header strong', '.set-hover-actions button', 'ul']) {
    assert.deepEqual(expandedSetTarget(root.querySelector(selector) as unknown as Element, items), { kind: 'set' });
  }
  assert.deepEqual(expandedSetTarget(root.querySelector('img') as unknown as Element, [items[1]]), { kind: 'native' });
  const retry = make('<button>Retry</button>');
  assert.deepEqual(expandedSetTarget(retry.firstElementChild as unknown as Element, items), { kind: 'native' });
});

test('gallery background excludes tiles and interactive controls but includes selection whitespace', () => {
  const root = make('<div class="wall-host"><div class="gallery-scroller"><div class="plate-wall"><div class="plate-cell"><a>Asset</a></div></div>' +
    '<div class="empty"><button>Retry</button></div></div><div class="gallery-selection-bar"><strong>Selected</strong><button>Clear</button></div>' +
    '<div class="wall-caption"><button>Filters</button></div></div>');
  for (const selector of ['.wall-host', '.gallery-scroller', '.plate-wall', '.empty', '.gallery-selection-bar', '.gallery-selection-bar strong']) {
    assert.equal(isGalleryBackground(root.querySelector(selector) as unknown as Element), true, selector);
  }
  for (const selector of ['.plate-cell', '.plate-cell a', '.empty button', '.gallery-selection-bar button', '.wall-caption', '.wall-caption button']) {
    assert.equal(isGalleryBackground(root.querySelector(selector) as unknown as Element), false, selector);
  }
  assert.equal(isGalleryBackground(null), false);
});
