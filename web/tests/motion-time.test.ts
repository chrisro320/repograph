import assert from 'node:assert/strict';
import test from 'node:test';
import { cssTime } from '../src/design/motion';

test('spring durations keep their length after the production build rewrites 450ms as .45s', () => {
  assert.equal(cssTime('450ms'), 450);
  assert.equal(cssTime(' .45s'), 450);
  assert.equal(cssTime('0.3s'), 300);
});
