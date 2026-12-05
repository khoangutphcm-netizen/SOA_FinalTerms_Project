import { imageFingerprint } from "./media-preview.mjs";
import { withDb } from "./content-shared.mjs";

try {
  const counts = await withDb("CONTENT", async (client) => {
    let lastId = null;
    let lastVariant = null;
    let updated = 0;
    let invalid = 0;
    for (;;) {
      const { rows } = await client.query(
        `SELECT b.asset_id,b.variant,b.object_key,b.body FROM public.asset_blobs b
         JOIN public.assets a ON a.id=b.asset_id
         JOIN public.asset_formats f ON f.id=a.format_id
         WHERE f.mime_type IN ('image/jpeg','image/png') AND b.image_fingerprint IS NULL
           AND ($1::uuid IS NULL OR (b.asset_id,b.variant) > ($1::uuid,$2::text))
         ORDER BY b.asset_id,b.variant LIMIT 5`,
        [lastId, lastVariant],
      );
      if (!rows.length) return { updated, invalid };
      for (const blob of rows) {
        lastId = blob.asset_id;
        lastVariant = blob.variant;
        try {
          const fingerprint = await imageFingerprint(blob.body);
          const { rowCount } = await client.query(
            `UPDATE public.asset_blobs SET image_fingerprint=$4
             WHERE asset_id=$1 AND variant=$2 AND object_key=$3 AND image_fingerprint IS NULL`,
            [blob.asset_id, blob.variant, blob.object_key, fingerprint],
          );
          updated += rowCount;
        } catch (error) {
          if (error.status !== 422) throw error;
          invalid++;
          console.error("Không đọc được ảnh", blob.asset_id, blob.variant);
        }
      }
    }
  });
  console.log(JSON.stringify(counts));
  if (counts.invalid) process.exitCode = 1;
} catch (error) {
  console.error("Không thể cập nhật dấu vân tay ảnh (" + (error.code ?? error.status ?? "kết nối") + ").");
  process.exitCode = 1;
}
