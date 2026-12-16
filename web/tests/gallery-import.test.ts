import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../src/api/fetch';
import { readQuery } from '../src/features/assets/galleryQuery';
import { assetQueryFromSavedParams } from '../src/shared/savedViews';
import { matchesMediaKind } from '../src/shared/mediaTypes';

test('external media are uploaded as files in one revisioned write with no source path', async t => {
  const files = [new File(['glTF'], 'Corpse_Amalgam.glb'), new File(['8BPS'], '女神.psd')];
  const paths = files.map(file => `Imports/${file.name}`);
  const request = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    assert.equal(url.pathname, '/api/assets/import');
    assert.equal(url.searchParams.get('category'), 'character/god');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('If-Match'), 'r1');
    assert.equal(new Headers(init.headers).has('Content-Type'), false);
    assert.ok(init.body instanceof FormData);
    assert.deepEqual(init.body.getAll('files'), files);
    return Response.json({ revision: 'r2', item: { paths } });
  });
  assert.deepEqual(await api.importAssets!({ files, category: 'character/god' }, 'r1'), { revision: 'r2', item: { paths } });
  assert.equal(request.mock.callCount(), 1);
});

test('PSD filtering keeps Photoshop sources distinct from rendered files and survives saved views', () => {
  const params = new URLSearchParams('kind=psd&sets=files');
  for (const query of [readQuery(params), assetQueryFromSavedParams(params)]) {
    assert.deepEqual(query.kind, ['psd']);
    assert.equal(query.sets, undefined);
    assert.ok(matchesMediaKind('test/figure.PSD', query.kind));
    assert.ok(matchesMediaKind('test/figure.psb', query.kind));
    assert.ok(!matchesMediaKind('psd/figure.psd.png', query.kind));
    assert.ok(matchesMediaKind('test/figure.PSD', ['image']));
  }
});
