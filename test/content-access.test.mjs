import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCatalog } from '../demo-catalog.mjs';
import { retainsBuyerAccess } from '../content-shared.mjs';
import { coverSource, purchaseLibrary } from '../public/concept/account-extras.js';
import { createUploadTools } from '../public/concept/upload.js';

const postId = '70ca0000-0000-4000-8000-000000000001';
async function request(path, method, caller = null) {
  return handleCatalog({url:path, method}, {}, path,
    (_, status, body) => ({status, body}), caller, async () => ({}));
}

test('purchases and purchase status require authentication', async () => {
  for (const [path, method] of [
    [`/api/demo/test-purchase/${postId}`, 'POST'],
    [`/api/demo/purchase-status/${postId}`, 'GET'],
    ['/api/demo/purchases', 'GET']
  ]) {
    assert.equal((await request(path, method)).status, 401);
  }
});

test('administration rejects guests and regular users', async () => {
  for (const caller of [null, {id:postId, role:'USER'}]) {
    assert.equal((await request('/api/demo/admin', 'GET', caller)).status, 403);
    assert.equal((await request(`/api/demo/admin-post/${postId}`, 'PUT', caller)).status, 403);
  }
});

test('receipt lists and retry require the appropriate session', async () => {
  assert.equal((await request('/api/demo/receipts', 'GET')).status, 401);
  assert.equal((await request('/api/demo/receipts/retry', 'POST')).status, 401);
  for (const caller of [null, {id:postId, role:'USER'}]) {
    assert.equal((await request('/api/demo/admin-receipts', 'GET', caller)).status, 403);
    assert.equal((await request('/api/demo/admin-receipts/retry', 'POST', caller)).status, 403);
  }
});

test('withdrawn purchases stay eligible for the library while takedowns block access', () => {
  assert.equal(retainsBuyerAccess({ status:"HIDDEN", moderation_state:"CLEAR" }), true);
  assert.equal(retainsBuyerAccess({ status:"HIDDEN", moderation_state:"TEMP_HIDDEN" }), true);
  assert.equal(retainsBuyerAccess({ status:"HIDDEN", moderation_state:"TAKEN_DOWN", withdrawn_at:"2026-01-01" }), false);
  assert.equal(retainsBuyerAccess({ status:"DRAFT", moderation_state:"CLEAR" }), false);
  const url = "/api/demo/media/" + postId;
  const html = purchaseLibrary([{ title:"Bài đã rút", purchase:{
    archived:true, canOpen:true, downloadState:"READY", purchasedAt:"2026-01-01", amountVnd:40000,
    files:[{ filename:"original.jpg", url }],
  }}], String, () => "#post/" + postId);
  assert.ok(html.includes("Tải tệp đã mua (1)"));
  assert.ok(html.includes(`href="${url}" download="original.jpg"`));
});

test('Premium covers use the thumbnail-only cover endpoint and remain selectable in upload', () => {
  assert.equal(coverSource({ cover_id:postId, cover_is_preview:true }), "/api/demo/cover/" + postId);
  assert.equal(coverSource({ cover_id:postId, cover_is_preview:false }), "/api/demo/media/" + postId);
  const file = { file:{name:"cover.jpg",size:512}, preview:"blob:album", premium:true };
  const nodes = new Map();
  const makeNode = () => ({ classList:{toggle() {}} });
  const form = {
    elements:{price:{value:"40000"}},
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, makeNode());
      return nodes.get(selector);
    },
  };
  createUploadTools({ files:[file], cover:file }, String).renderUploadFiles(form);
  const markup = nodes.get("#upload-files").innerHTML;
  assert.match(markup, /data-upload-premium="0"[^>]*checked/);
  assert.doesNotMatch(markup, /data-upload-premium="0"[^>]*disabled/);
  assert.match(markup, /Đại diện · Premium/);
});

test('wallets have no self-credit or user transfer endpoint', async () => {
  const caller = { id: postId, role: 'USER' };
  for (const action of ['top-up', 'transfer']) {
    assert.equal((await request('/api/demo/wallet/' + action, 'POST', caller)).status, 404);
  }
});
