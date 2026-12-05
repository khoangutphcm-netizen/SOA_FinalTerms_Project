import { commerce } from "./commerce-client.mjs";
import { withDb, problem, originalExists } from "./content-shared.mjs";
import { archivePurchasedPosts } from "./content-purchase-archive.mjs";
export async function testPurchase(id, caller, expectedPrice) {
  return withDb("CONTENT", async (content) => {
    await content.query("BEGIN");
    try {
      const {
        rows: [post],
      } = await content.query(
        "SELECT author_id,title,price_vnd FROM public.posts WHERE id=$1 AND status='PUBLISHED' FOR SHARE",
        [id],
      );
      if (!post) throw problem(409, "Tác phẩm hiện không mở bán.");
      if (post.author_id === caller.id || Number(post.price_vnd) <= 0)
        throw problem(409, "Chỉ có thể mua thử tác phẩm Premium của người khác.");
      if (expectedPrice !== Number(post.price_vnd))
        throw problem(409, "Giá đã thay đổi. Hãy tải lại tác phẩm để xác nhận.");
      const { rows: files } = await content.query(
        `SELECT ${originalExists} AS available FROM public.assets a WHERE a.post_id=$1 AND a.purpose='FULL' AND a.status='READY'`,
        [id],
      );
      if (
        !files.length ||
        !files.every((file) => file.available)
      ) {
        throw problem(
          409,
          "Tạm dừng mua vì một hoặc nhiều tệp Premium hiện không khả dụng.",
        );
      }
      // Persist the archive before charging. The outer lock keeps the post on sale
      // and its files stable until Commerce responds.
      await withDb("CONTENT", (archive) => archivePurchasedPosts(archive, [id]));
      try {
        return await commerce("/test-purchase", {
          buyerId: caller.id,
          postId: id,
          price: expectedPrice,
          authorId: post.author_id,
          title: post.title.slice(0, 140),
        });
      } catch (error) {
        if (error.status === 503) return { status: "VERIFYING" };
        throw error;
      }
    } finally {
      await content.query("ROLLBACK").catch(() => {});
    }
  });
}
