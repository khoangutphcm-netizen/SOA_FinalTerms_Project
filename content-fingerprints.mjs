import { createHash } from "node:crypto";
import { fingerprintPixels } from "./media-preview.mjs";
import { problem } from "./content-shared.mjs";

const side = 32;
const lowFrequencies = 8;
const maxDistance = 8;
const cosines = Array.from({ length: lowFrequencies }, (_, k) =>
  Array.from({ length: side }, (_, n) => Math.cos((2 * n + 1) * k * Math.PI / (2 * side))),
);

export function perceptualHash(pixels) {
  // Near-flat images have too little structure for a meaningful visual match.
  if (Math.max(...pixels) - Math.min(...pixels) <= 2) return null;
  const horizontal = Array.from({ length: side }, (_, y) =>
    cosines.map((wave) => wave.reduce((sum, factor, x) => sum + pixels[y * side + x] * factor, 0)),
  );
  const low = cosines.flatMap((wave, ky) =>
    Array.from({ length: lowFrequencies }, (_, kx) => {
      const coefficient = wave.reduce((sum, factor, y) => sum + horizontal[y][kx] * factor, 0);
      const normalized = coefficient * (kx === 0 ? Math.SQRT1_2 : 1) * (ky === 0 ? Math.SQRT1_2 : 1);
      return Math.abs(normalized) < 1e-7 ? 0 : normalized;
    }),
  );
  const sorted = low.slice(1).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return low.map((coefficient) => coefficient > median ? "1" : "0").join("");
}

const originalFields = `a.id,a.filename,sha256(b.body) AS sha,
  CASE WHEN f.kind='IMAGE' THEN b.body END AS image`;
const originals = `FROM public.assets a
  JOIN public.asset_formats f ON f.id=a.format_id
  JOIN public.asset_blobs b ON b.asset_id=a.id AND b.variant='ORIGINAL' AND b.object_key=a.original_key
  WHERE a.status='READY'`;

export async function fingerprintAsset(asset) {
  try {
    return { ...asset, phash: asset.image ? perceptualHash(await fingerprintPixels(asset.image)) : null };
  } catch (error) {
    if (error.status === 422) throw problem(422, `Không đọc được ảnh “${asset.filename}” để kiểm tra trùng lặp. Hãy thay ảnh trong bản nháp.`);
    throw error;
  }
}

export function storeFingerprint(client, { id, sha, phash }) {
  return client.query(
    `INSERT INTO public.asset_fingerprints(asset_id,sha256,phash64)
       VALUES($1,$2,$3::bit(64)) ON CONFLICT (asset_id) DO NOTHING`,
    [id, sha, phash],
  );
}

export async function checkPublication(client, postId) {
  const { rows } = await client.query(
    `SELECT ${originalFields} ${originals} AND a.post_id=$1 ORDER BY a.position`,
    [postId],
  );
  const candidates = [];
  for (const asset of rows) candidates.push(await fingerprintAsset(asset));

  // Serialize only the comparison and publication so two authors cannot publish
  // the same file before either transaction's fingerprints become visible.
  await client.query("SELECT pg_advisory_xact_lock(246810, 18)");
  await rejectDuplicates(client, candidates, postId, "Bài vẫn ở bản nháp.");
  for (const asset of candidates) await storeFingerprint(client, asset);
}

export async function checkDraftUpload(client, files, postId) {
  const candidates = [];
  for (const file of files) {
    if (file.id) continue;
    candidates.push(await fingerprintAsset({
      filename: file.name,
      sha: createHash("sha256").update(file.bytes).digest(),
      image: file.extension === "mp4" ? null : file.bytes,
    }));
  }
  await rejectDuplicates(client, candidates, postId, "Chưa lưu thay đổi.");
}

async function rejectDuplicates(client, candidates, postId, statusMessage) {
  for (const asset of candidates) {
    const { rows: [match] } = await client.query(
      `SELECT p.id,p.status,fp.sha256=$1 AS exact,
              bit_count(fp.phash64 # $2::bit(64)) AS distance
         FROM public.asset_fingerprints fp
         JOIN public.assets a ON a.id=fp.asset_id
         JOIN public.posts p ON p.id=a.post_id
        WHERE p.id<>$3 AND p.published_at IS NOT NULL
          AND (fp.sha256=$1 OR bit_count(fp.phash64 # $2::bit(64))<=$4)
        ORDER BY exact DESC,distance ASC NULLS LAST,p.published_at,p.id LIMIT 1`,
      [asset.sha, asset.phash, postId, maxDistance],
    );
    if (match) {
      const reason = match.exact ? "trùng với một tệp đã phát hành" :
        `gần giống ảnh đã phát hành (chênh ${match.distance}/64 bit)`;
      const reference = match.status === "PUBLISHED" ? ` Mã bài đối chiếu: ${match.id}.` : "";
      throw problem(409, `Tệp “${asset.filename}” ${reason}.${reference} ${statusMessage} Hãy thay tệp hoặc liên hệ quản trị viên để kiểm tra.`);
    }
  }
}

export async function indexPublishedFingerprints(client) {
  let cursor = null;
  let indexed = 0;
  let exactOnly = 0;
  while (true) {
    const { rows } = await client.query(
      `SELECT a.id FROM public.assets a JOIN public.posts p ON p.id=a.post_id
        WHERE p.published_at IS NOT NULL AND a.status='READY'
          AND ($1::uuid IS NULL OR a.id>$1)
          AND NOT EXISTS (SELECT 1 FROM public.asset_fingerprints fp WHERE fp.asset_id=a.id)
        ORDER BY a.id LIMIT 50`,
      [cursor],
    );
    if (!rows.length) return { indexed, exactOnly };
    for (const { id } of rows) {
      cursor = id;
      const { rows: [asset] } = await client.query(
        `SELECT ${originalFields} ${originals} AND a.id=$1`, [id],
      );
      if (!asset) continue;
      let fingerprint;
      try {
        fingerprint = await fingerprintAsset(asset);
      } catch (error) {
        if (error.status !== 422) throw error;
        fingerprint = { ...asset, phash: null };
        exactOnly++;
      }
      await storeFingerprint(client, fingerprint);
      indexed++;
    }
  }
}
