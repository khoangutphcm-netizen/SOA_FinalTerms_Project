import test from "node:test";
import assert from "node:assert/strict";
import { checkDraftUpload, checkPublication, perceptualHash } from "../content-fingerprints.mjs";

const pixels = Buffer.from(Array.from({ length: 1024 }, (_, i) =>
  35 + ((i * 7 + Math.floor(i / 32) * 11) % 150)));

test("pHash uses 64 bits and remains stable across uniform brightness changes", () => {
  const original = perceptualHash(pixels);
  assert.match(original, /^[01]{64}$/);
  assert.equal(perceptualHash(pixels.map((value) => value + 20)), original);
  assert.equal(perceptualHash(Buffer.alloc(1024, 128)), null);
});

test("publication fingerprints are saved only after the duplicate check", async () => {
  for (const match of [{ id: "p1", status: "PUBLISHED", exact: true },
    { id: "p2", status: "HIDDEN", exact: false, distance: 8 }, null]) {
    const calls = [];
    const client = { async query(sql, params) {
      calls.push(sql);
      if (sql.includes("sha256(b.body)"))
        return { rows: [{ id: "asset", filename: "cong-vien.mp4", sha: Buffer.alloc(32) }] };
      if (sql.includes("bit_count")) {
        assert.deepEqual(params.slice(2), ["draft", 8]);
        return { rows: match ? [match] : [] };
      }
      return { rows: [] };
    }};
    const publication = checkPublication(client, "draft");
    if (match) await assert.rejects(publication, (error) => {
      assert.equal(error.status, 409);
      assert.match(error.message, /cong-vien\.mp4/);
      assert.equal(error.message.includes("Mã bài đối chiếu"), match.status === "PUBLISHED");
      return true;
    });
    else await publication;
    assert.match(calls[1], /pg_advisory_xact_lock/);
    assert.equal(calls.some((sql) => sql.includes("INSERT INTO public.asset_fingerprints")), !match);
  }
});

test("saving a draft rejects duplicate new files and skips retained files", async () => {
  const files = [{ id: "retained" }, { name: "duplicate.mp4", extension: "mp4", bytes: Buffer.from("sample") }];
  let comparisons = 0;
  const client = { async query(sql, params) {
    comparisons++;
    assert.ok(sql.includes("p.id<>$3 AND p.published_at IS NOT NULL"));
    assert.equal(params[0].length, 32);
    assert.deepEqual(params.slice(1), [null, "draft", 8]);
    return { rows: [{ id: "published", exact: true, status: "PUBLISHED" }] };
  }};
  await assert.rejects(checkDraftUpload(client, files, "draft"), { status: 409, message: /duplicate.mp4.*Chưa lưu/ });
  assert.equal(comparisons, 1);
});
