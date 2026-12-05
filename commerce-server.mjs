import { createServer } from "node:http";
import { bindHost, servicePort } from "./service-network.mjs";
import { connect } from "./demo-accounts.mjs";
import {
  changeWallet, debitWallet,
  topUpLimits, topUpAmountMessage, validTopUpAmount, topUpWallet, walletSummary,
} from "./commerce-wallet.mjs";
import { createCheckout, handleStripeWebhook } from "./commerce-stripe.mjs";
import { deliverReceipt, listReceipts, retryReceipt } from "./commerce-receipts.mjs";
import { changeMarketplaceOrder, marketplaceReport, recordMarketplaceSplit, sellerSettlements } from "./commerce-marketplace.mjs";
import { adminPayouts, decidePayout, requestPayout, sellerPayouts } from "./commerce-payouts.mjs";
import { callService } from "./internal-services.mjs";
import { createServiceMetrics } from "./grafana-prometheus/service-metrics.mjs";

const token = process.env.PCK_INTERNAL_TOKEN;
if (!token) throw new Error("PCK_INTERNAL_TOKEN is required");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const problem = (status, message) =>
  Object.assign(new Error(message), { status });

async function withCommerceDb(work) {
  const client = connect("COMMERCE");
  client.on("error", () => {});
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function rows(sql, params) {
  return withCommerceDb(
    async (client) => (await client.query(sql, params)).rows,
  );
}

function paidSales(postIds = null) {
  return rows(
    `SELECT post_id,count(*)::int AS "paidCount",sum(amount_vnd)::text AS "revenueVnd"
     FROM public.orders WHERE status='PAID'
     ${postIds ? "AND post_id=ANY($1::uuid[])" : ""}
     GROUP BY post_id`,
    postIds ? [postIds] : [],
  );
}

async function readRawBody(req, limit = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw problem(413, "Yêu cầu quá lớn.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const body = await readRawBody(req);
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw problem(400, "JSON không hợp lệ.");
  }
}

function send(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

async function recordTestPurchase(id, caller, expectedPrice, post) {
  if (post.author_id === caller.id || Number(post.price_vnd) <= 0) {
    throw problem(409, "Chỉ có thể mua thử tác phẩm Premium của người khác.");
  }
  return withCommerceDb(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
        [caller.id, id],
      );
      const {
        rows: [existing],
      } = await client.query(
        `
        SELECT o.id,o.status FROM public.entitlements e JOIN public.orders o ON o.id=e.source_order_id
        WHERE e.buyer_id=$1 AND e.post_id=$2`,
        [caller.id, id],
      );
      if (existing) {
        await client.query("COMMIT");
        return { ...existing, reused: true };
      }
      if (expectedPrice !== Number(post.price_vnd))
        throw problem(409, "Giá đã thay đổi. Hãy tải lại tác phẩm để xác nhận.");
      const balanceVnd = await debitWallet(client, caller.id, expectedPrice);
      const {
        rows: [order],
      } = await client.query(
        `
        INSERT INTO public.orders (buyer_id,post_id,amount_vnd,seller_id,provider,expires_at)
        VALUES ($1,$2,$3,$4,'PCK_WALLET_TEST',now()+interval '15 minutes')
        ON CONFLICT (buyer_id,post_id) WHERE status='PENDING' DO NOTHING RETURNING id`,
        [caller.id, id, post.price_vnd, post.author_id],
      );
      if (!order) throw problem(409, "Đã có một đơn đang chờ cho tác phẩm này.");
      await client.query(
        `
        INSERT INTO public.payment_events (order_id,provider,event_key,payload)
        VALUES ($1,'PCK_WALLET_TEST',$2,'{"mode":"demo_wallet","result":"success"}'::jsonb)`,
        [order.id, "pck-wallet:" + order.id],
      );
      await client.query(
        "UPDATE public.orders SET status='PAID',paid_at=now(),provider_transaction_id=$2 WHERE id=$1",
        [order.id, "pck-wallet:" + order.id],
      );
      await client.query(
        `INSERT INTO public.wallet_entries (user_id,kind,amount_vnd,balance_after_vnd,order_id,post_id)
         VALUES ($1,'PURCHASE',-$2::bigint,$3,$4,$5)`,
        [caller.id, expectedPrice, balanceVnd, order.id, id],
      );
      await recordMarketplaceSplit(client, order.id, expectedPrice);
      await client.query(
        "INSERT INTO public.entitlements (buyer_id,post_id,source_order_id) VALUES ($1,$2,$3)",
        [caller.id, id, order.id],
      );
      await client.query(
        `INSERT INTO public.receipts (user_id,order_id,provider,provider_reference,amount_vnd,post_title)
          VALUES ($1,$2,'PCK_WALLET_TEST',$3,$4,$5)`,
        [caller.id, order.id, "pck-wallet:" + order.id, expectedPrice, post.title],
      );
      await client.query("COMMIT");
      return { id: order.id, status: "PAID", reused: false, balanceVnd };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

const server = createServer(async (req, res) => {
  metrics.recordRequest(req, res);
  if (req.headers.authorization !== "Bearer " + token)
    return send(res, 403, { message: "Yêu cầu nội bộ." });
  try {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (req.method === "POST" && pathname === "/stripe/webhook") {
      const payload = await readRawBody(req, 65536);
      await handleStripeWebhook(payload, req.headers["stripe-signature"], (buyerId, amount, requestId, sessionId) =>
        withCommerceDb((client) => topUpWallet(client, buyerId, amount, requestId, sessionId)));
      return send(res, 200, { received: true });
    }
    if (req.method === "POST" && pathname === "/wallet/stripe-checkout")
      return send(res, 200, await createCheckout(await readBody(req)));
    if (req.method === "GET") {
      if (pathname === "/health") {
        await rows("SELECT 1");
        return send(res, 200, {
          status: "ok",
          message: "Commerce đã kết nối PostgreSQL.",
        });
      }
      if (pathname === "/paid-count") {
        const [result] = await rows(
          "SELECT count(*)::int AS count FROM public.orders WHERE status='PAID'",
        );
        return send(res, 200, result);
      }
      if (pathname === "/admin/sales") {
        return send(res, 200, await paidSales());
      }
      const buyerId = searchParams.get("buyerId");
      const postId = searchParams.get("postId");
      if (pathname === "/payouts" || pathname === "/admin/payouts") {
        const page = Number(searchParams.get("page") || 1);
        const payoutId = searchParams.get("payoutId") || null;
        if (!Number.isSafeInteger(page) || page < 1 || page > 10000 ||
            (payoutId && !uuid.test(payoutId)) || (pathname === "/payouts" && !uuid.test(buyerId)))
          throw problem(400, "Bộ lọc chi trả không hợp lệ.");
        return send(res, 200, await withCommerceDb((client) => pathname === "/payouts"
          ? sellerPayouts(client, buyerId, page)
          : adminPayouts(client, page, payoutId)));
      }
      if (pathname === "/marketplace/due") {
        const after = searchParams.get("after") || null;
        if (after && !uuid.test(after)) throw problem(400, "Mốc đối soát không hợp lệ.");
        return send(res, 200, await rows(
          `SELECT t.order_id,o.post_id FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
            WHERE t.state='HELD' AND t.release_at<=now() AND ($1::uuid IS NULL OR t.order_id>$1)
            ORDER BY t.order_id LIMIT 25`, [after]));
      }
      if (pathname === "/admin/marketplace") {
        const orderId = searchParams.get("orderId") || null;
        const page = Number(searchParams.get("page") || 1);
        if ((orderId && !uuid.test(orderId)) || !Number.isSafeInteger(page) || page < 1 || page > 10000)
          throw problem(400, "Bộ lọc đối soát không hợp lệ.");
        const result = await withCommerceDb((client) =>
          marketplaceReport(client, { offset: (page - 1) * 25, orderId }));
        return send(res, 200, { ...result, page });
      }
      if (pathname === "/admin/receipts" || (pathname === "/receipts" && uuid.test(buyerId))) {
        const userId = pathname === "/receipts" ? buyerId : null;
        const page = Number(searchParams.get("page") || 1);
        if (!Number.isSafeInteger(page) || page < 1 || page > 10000)
          throw problem(400, "Trang biên nhận không hợp lệ.");
        const search = (searchParams.get("q") || "").trim().slice(0, 120);
        return send(res, 200, await withCommerceDb((client) => listReceipts(client, userId, search, page)));
      }
      if (pathname === "/wallet" && uuid.test(buyerId)) {
        const includeHistory = searchParams.get("history") !== "0";
        const wallet = await withCommerceDb(async (client) => ({
          ...await walletSummary(client, buyerId, includeHistory),
          ...(includeHistory ? await sellerSettlements(client, buyerId) : {}),
        }));
        return send(res, 200, { ...wallet, topUpLimits });
      }
      if (pathname === "/purchases" && uuid.test(buyerId)) {
        return send(
          res,
          200,
          await rows(
            `SELECT e.post_id,o.id AS order_id,o.amount_vnd,COALESCE(o.paid_at,e.granted_at) AS purchased_at
              FROM public.entitlements e JOIN public.orders o ON o.id=e.source_order_id
              WHERE e.buyer_id=$1 ORDER BY purchased_at DESC,e.post_id`,
            [buyerId],
          ),
        );
      }
      if (
        pathname === "/entitlement" &&
        uuid.test(buyerId) &&
        uuid.test(postId)
      ) {
        const rights = await rows(
          "SELECT 1 FROM public.entitlements WHERE buyer_id=$1 AND post_id=$2",
          [buyerId, postId],
        );
        return send(res, 200, { allowed: rights.length > 0 });
      }
    }
    if (req.method === "POST" && pathname === "/sales/by-post") {
      const { postIds } = (await readBody(req)) ?? {};
      if (!Array.isArray(postIds) || postIds.length > 100 ||
          postIds.some(id => typeof id !== "string" || !uuid.test(id)))
        throw problem(400, "Danh sách tác phẩm không hợp lệ.");
      return send(res, 200, postIds.length ? await paidSales(postIds) : []);
    }
    if (req.method === "POST" && pathname === "/sales/report") {
      const { sellerId, legacyPostIds, includeSeller, from, to } = (await readBody(req)) ?? {};
      const reportDate = (date) => date === null || (typeof date === "string" &&
        /^[1-9]\d{3}-(0[1-9]|1[0-2])-01$/.test(date));
      if (typeof sellerId !== "string" || !uuid.test(sellerId) ||
          !Array.isArray(legacyPostIds) || legacyPostIds.length > 90 ||
          legacyPostIds.some(id => typeof id !== "string" || !uuid.test(id)) ||
          typeof includeSeller !== "boolean" || !reportDate(from) || !reportDate(to))
        throw problem(400, "Kỳ báo cáo hoặc danh sách tác phẩm không hợp lệ.");
      return send(res, 200, await rows(
        `SELECT o.post_id, count(*)::int AS "paidCount",
                sum(COALESCE(t.seller_vnd,o.amount_vnd))::text AS "revenueVnd", max(o.paid_at) AS "lastSoldAt"
         FROM public.orders o LEFT JOIN public.platform_treasury t ON t.order_id=o.id
         WHERE o.status='PAID'
           AND (($2::boolean AND o.seller_id=$1) OR (o.seller_id IS NULL AND o.post_id=ANY($3::uuid[])))
           AND ($4::date IS NULL OR o.paid_at >= ($4::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
           AND ($5::date IS NULL OR o.paid_at < ($5::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
         GROUP BY o.post_id`,
        [sellerId, includeSeller, legacyPostIds, from, to],
      ));
    }
    if (req.method === "POST" && pathname === "/payouts") {
      const { orderId, sellerId } = (await readBody(req)) ?? {};
      if (!uuid.test(orderId) || !uuid.test(sellerId))
        throw problem(400, "Mã đơn hoặc người bán không hợp lệ.");
      return send(res, 200, await withCommerceDb((client) => requestPayout(client, { orderId, sellerId })));
    }
    if (req.method === "POST" && pathname === "/admin/payouts") {
      const { payoutId, actorId, action, reason } = (await readBody(req)) ?? {};
      if (!uuid.test(payoutId) || !uuid.test(actorId) || !["APPROVE","REJECT"].includes(action) ||
          typeof reason !== "string" || !reason.trim() || reason.length > 400)
        throw problem(400, "Kiểm tra yêu cầu chi trả, thao tác và lý do.");
      return send(res, 200, await withCommerceDb((client) =>
        decidePayout(client, { payoutId, actorId, action, reason: reason.trim() })));
    }
    if (req.method === "POST" && pathname === "/admin/marketplace") {
      const { orderId, actorId, action, reason } = (await readBody(req)) ?? {};
      if (!uuid.test(orderId) || (!uuid.test(actorId) && !(action === "SETTLE" && actorId === null)) ||
          !["HOLD","RESUME","SETTLE","SETTLE_EARLY","REFUND"].includes(action) ||
          typeof reason !== "string" || !reason.trim() || reason.length > 400)
        throw problem(400, "Kiểm tra mã đơn, thao tác và lý do đối soát.");
      return send(res, 200, await withCommerceDb((client) =>
        changeMarketplaceOrder(client, { orderId, actorId, action, reason: reason.trim() })));
    }
    if (req.method === "POST" && pathname === "/admin/wallet-balances") {
      const { userIds } = (await readBody(req)) ?? {};
      if (!Array.isArray(userIds) || userIds.length > 25 ||
          userIds.some(id => typeof id !== "string" || !uuid.test(id)))
        throw problem(400, "Danh sách tài khoản không hợp lệ.");
      return send(res, 200, await rows(
        'SELECT user_id AS "userId",balance_vnd::int AS "balanceVnd" FROM public.wallets WHERE user_id=ANY($1::uuid[])',
        [userIds],
      ));
    }
    if (req.method === "POST" && pathname === "/admin/wallet-balance") {
      const { buyerId, balance, expectedBalance, requestId, actorId } = (await readBody(req)) ?? {};
      if (![buyerId, requestId, actorId].every(id => typeof id === "string" && uuid.test(id)) ||
          ![balance, expectedBalance].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000))
        throw problem(400, "Nhập số dư demo từ 0 đến 1.000.000.000 ₫.");
      return send(res, 200, await withCommerceDb((client) =>
        changeWallet(client, buyerId.toLowerCase(), balance - expectedBalance, requestId.toLowerCase(), {
          actorId: actorId.toLowerCase(), expectedBalance,
        }),
      ));
    }
    if (req.method === "POST" && ["/receipts/retry", "/admin/receipts/retry"].includes(pathname)) {
      const { id, userId } = (await readBody(req)) ?? {};
      if (!uuid.test(id) || (pathname === "/receipts/retry" && !uuid.test(userId)))
        throw problem(400, "Mã biên nhận không hợp lệ.");
      const owner = pathname === "/receipts/retry" ? userId : null;
      const queued = await withCommerceDb((client) => retryReceipt(client, id, owner));
      if (!queued) throw problem(404, "Biên nhận không khả dụng để gửi lại.");
      return send(res, 200, { queued });
    }
    if (req.method === "POST" && pathname === "/wallet/top-up") {
      const { buyerId, amount, requestId } = (await readBody(req)) ?? {};
      if (typeof buyerId !== "string" || !uuid.test(buyerId) ||
          typeof requestId !== "string" || !uuid.test(requestId) || !validTopUpAmount(amount)) {
        throw problem(400, topUpAmountMessage);
      }
      return send(res, 200, await withCommerceDb((client) =>
        topUpWallet(client, buyerId, amount, requestId),
      ));
    }
    if (req.method === "POST" && pathname === "/test-purchase") {
      const { buyerId, postId, price, authorId, title } = (await readBody(req)) ?? {};
      if (
        ![buyerId, postId, authorId].every(
          (id) => typeof id === "string" && uuid.test(id),
        ) ||
        !Number.isSafeInteger(price) ||
        price <= 0
      )
        throw problem(400, "Đơn không hợp lệ.");
      return send(
        res,
        200,
        await recordTestPurchase(postId.toLowerCase(), { id: buyerId.toLowerCase() }, price, {
          author_id: authorId.toLowerCase(),
          price_vnd: price,
          title: typeof title === "string" ? title.slice(0, 140) : null,
        }),
      );
    }
    send(res, 404, { message: "Không tìm thấy API Commerce." });
  } catch (error) {
    send(res, error.status || 503, {
      message: error.status
        ? error.message
        : "Không truy cập được Commerce DB.",
    });
  }
});

const port = servicePort("COMMERCE");
const metrics = createServiceMetrics("commerce", Number(process.env.METRICS_PORT || 9462));
let deliveringReceipts = false;
const receiptWorker = setInterval(async () => {
  if (deliveringReceipts) return;
  deliveringReceipts = true;
  try {
    for (let i = 0; i < 5; i++) {
      const delivered = await deliverReceipt(withCommerceDb, (receipt) =>
        callService("IDENTITY", "send-receipt-email", receipt, { timeoutMs: 45000 }));
      if (!delivered) break;
    }
  } catch (error) {
    if (error.code !== "42P01") console.error("Không xử lý được hàng chờ biên nhận.");
  } finally {
    deliveringReceipts = false;
  }
}, 10000);
receiptWorker.unref();
server.on("close", () => clearInterval(receiptWorker));
server.listen(port, bindHost, () =>
  console.log("PCK Commerce: " + port),
);
