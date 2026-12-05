import { originalExists } from "./content-shared.mjs";

export async function archivePurchasedPosts(client, postIds) {
  if (!postIds.length) return;
  await client.query(
    `WITH archived AS (
       INSERT INTO public.purchased_post_archives (post_id,title)
       SELECT p.id,p.title FROM public.posts p WHERE p.id=ANY($1::uuid[]) ORDER BY p.id
       ON CONFLICT (post_id) DO NOTHING
       RETURNING post_id
     )
     INSERT INTO public.purchased_asset_archives (post_id,asset_id,filename,position)
     SELECT a.post_id,a.id,a.filename,a.position FROM public.assets a
     WHERE a.post_id=ANY($1::uuid[])
       AND (EXISTS (SELECT 1 FROM archived WHERE post_id=a.post_id) OR
            EXISTS (SELECT 1 FROM public.purchased_post_archives WHERE post_id=a.post_id))
       AND a.status='READY' AND a.purpose='FULL' AND ${originalExists}
     ORDER BY a.post_id,a.id
     ON CONFLICT (post_id,asset_id) DO NOTHING`,
    [postIds],
  );
}
