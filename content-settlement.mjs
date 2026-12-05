import { commerce } from "./commerce-client.mjs";
import { callService } from "./internal-services.mjs";
import { problem, withDb } from "./content-shared.mjs";

export function withClearedPost(postId, operation) {
  return withDb("CONTENT", async (client) => {
    await client.query("BEGIN");
    try {
      const { rows: [post] } = await client.query(
        "SELECT moderation_state FROM public.posts WHERE id=$1 FOR SHARE", [postId]);
      if (!post || post.moderation_state !== "CLEAR")
        throw problem(409, "Tác phẩm cần xử lý kiểm duyệt trước khi đối soát.");
      const review = await callService("COMMUNITY", "review-required", { postId }, { timeoutMs: 5000 });
      if (review.blocked) throw problem(409, "Hãy xử lý báo cáo đang mở trước khi đối soát.");
      return await operation();
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  });
}

export function settleMarketplaceOrder(order, input) {
  return withClearedPost(order.post_id, () => commerce("/admin/marketplace", { orderId: order.order_id, ...input }));
}

export function startAutomaticSettlement() {
  let busy = false;
  let cursor = "";
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const orders = await commerce("/marketplace/due?" + new URLSearchParams({ after: cursor }));
      for (const order of orders) {
        try {
          await settleMarketplaceOrder(order, { action: "SETTLE", actorId: null, reason: "Tự động đối soát đến hạn" });
        } catch (error) {
          if (error.status !== 409) throw error;
        }
        cursor = order.order_id;
      }
      if (orders.length < 25) cursor = "";
    } catch {
      // Keep eligible orders available for the next interval if a service is down.
    } finally {
      busy = false;
    }
  }, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
