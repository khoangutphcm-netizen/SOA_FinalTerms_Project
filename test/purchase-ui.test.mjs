import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePurchase } from '../public/concept/purchase.js';
import { galleryFrame } from '../public/concept/gallery.js';

test('confirmed purchase refreshes the selected premium file', async () => {
  const previousWindow = globalThis.window;
  globalThis.window = {confirm:() => true};
  const control = {dataset:{action:'test-purchase',id:'post-id',next:'2000'}, nextElementSibling:{}, isConnected:true};
  const requests = [];
  let rendered;
  try {
    await handlePurchase({
      api:async () => { throw new Error('unexpected status query'); },
      json:async (...args) => { requests.push(args); return {status:'PAID'}; },
      notice:() => {}, render:async value => { rendered = value; },
      getSelectedMedia:() => ({selected:{id:'cover',premium:false},firstPremium:{id:'premium'}})
    }, control);
    assert.deepEqual(requests, [['test-purchase/post-id','POST',{price:2000}]]);
    assert.deepEqual(rendered, {selectedMediaId:'premium'});
    assert.equal(control.disabled,false);
  } finally { globalThis.window = previousWindow; }
});

test('checking a confirmed purchase does not create another order', async () => {
  const control = {dataset:{action:'check-purchase',id:'post-id'}, nextElementSibling:{}, isConnected:true};
  let requests = 0;
  await handlePurchase({
    api:async () => { requests++; return {status:'PAID'}; },
    json:async () => { throw new Error('unexpected purchase'); },
    notice:() => {}, render:async () => {},
    getSelectedMedia:() => ({selected:null,firstPremium:null})
  }, control);
  assert.equal(requests,1);
  assert.equal(control.disabled,false);
});

test('gallery switches between a protected preview and an entitled original', () => {
  const preview = '/api/demo/preview/file';
  const original = '/api/demo/media/file';
  const options = { esc: String, kindNames: { VIDEO: 'Video' } };
  const file = { filename: 'clip.mp4', kind: 'VIDEO', premium: true, previewUrl: preview };
  const locked = galleryFrame([{ ...file, locked: true }], 0, options);
  assert.ok(locked.includes(`src="${preview}"`));
  assert.ok(locked.includes('controlslist="nodownload"'));
  assert.ok(locked.includes('class="media-loading" role="status"'));
  assert.ok(!locked.includes('Tải bản gốc'));

  const entitled = { ...file, url: original };
  assert.ok(galleryFrame([entitled], 0, options).includes(`src="${original}"`));
  const alternate = galleryFrame([entitled], 0, { ...options, showOriginal: false });
  assert.ok(alternate.includes(`src="${preview}"`));
  assert.ok(alternate.includes(`href="${original}"`));
  assert.ok(!galleryFrame([{ ...file, previewUrl: null }], 0, options).includes('media-loading'));
});
