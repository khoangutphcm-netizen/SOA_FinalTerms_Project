import { randomUUID } from "node:crypto";

const problem = (status, message) => Object.assign(new Error(message), { status });
const commissionBps = 2000;
const taxBps = 1000;
const basis = 10000n;

export function marketplaceSplit(amount) {
  const gross = BigInt(amount);
  const roundedFee = (gross * BigInt(commissionBps) + basis / 2n) / basis;
  const commission = roundedFee === 0n ? 1n : roundedFee;
  const taxDivisor = basis + BigInt(taxBps);
  const tax = (commission * BigInt(taxBps) + taxDivisor / 2n) / taxDivisor;
  return { commission: String(commission), tax: String(tax), seller: String(gross - commission) };
}

export function recordMarketplaceSplit(client, orderId, amount) {
  const { commission, tax, seller } = marketplaceSplit(amount);
  return client.query(
    `INSERT INTO public.platform_treasury
       (order_id,gross_vnd,commission_bps,tax_bps,commission_vnd,tax_vnd,seller_vnd,release_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,
       (date_trunc('month', (now() AT TIME ZONE 'Asia/Ho_Chi_Minh') + interval '14 days')
        + interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh')`,
    [orderId, amount, commissionBps, taxBps, commission, tax, seller],
  );
}

export async function sellerSettlements(client, sellerId) {
  const { rows: [summary] } = await client.query(
    `SELECT COALESCE(sum(t.seller_vnd) FILTER (WHERE t.state IN ('HELD','DISPUTED')),0)::text AS "pendingVnd",
        COALESCE(sum(t.seller_vnd) FILTER (WHERE t.state='SETTLED' AND p.state IS DISTINCT FROM 'PAID' AND w.id IS NULL AND t.seller_vnd>0),0)::text AS "settledVnd",
        COALESCE(sum(p.amount_vnd) FILTER (WHERE p.state='REQUESTED'),0)::text AS "requestedPayoutVnd",
        COALESCE(sum(p.amount_vnd) FILTER (WHERE p.state='PAID'),0)::text AS "paidPayoutVnd",
        COALESCE(sum(w.amount_vnd),0)::text AS "creditedVnd",
        min(t.release_at) FILTER (WHERE t.state='HELD') AS "nextReleaseAt"
     FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
     LEFT JOIN public.seller_payouts p ON p.order_id=t.order_id AND p.state IN ('REQUESTED','PAID')
     LEFT JOIN public.wallet_entries w ON w.sale_order_id=t.order_id
     WHERE o.seller_id=$1`,
    [sellerId],
  );
  return summary;
}

export async function marketplaceReport(client, { offset = 0, orderId = null } = {}) {
  const { rows: [summary] } = await client.query(
    `SELECT COALESCE(sum(t.gross_vnd) FILTER (WHERE t.state<>'REFUNDED'),0)::text AS "grossVnd",
       COALESCE(sum(t.commission_vnd-t.tax_vnd) FILTER (WHERE t.state<>'REFUNDED'),0)::text AS "netFeeVnd",
       COALESCE(sum(t.tax_vnd) FILTER (WHERE t.state<>'REFUNDED'),0)::text AS "taxVnd",
       COALESCE(sum(t.seller_vnd) FILTER (WHERE t.state IN ('HELD','DISPUTED')),0)::text AS "pendingVnd",
       COALESCE(sum(t.seller_vnd) FILTER (WHERE t.state='SETTLED' AND p.state IS DISTINCT FROM 'PAID' AND w.id IS NULL AND t.seller_vnd>0),0)::text AS "settledVnd",
       COALESCE(sum(p.amount_vnd) FILTER (WHERE p.state='REQUESTED'),0)::text AS "requestedPayoutVnd",
       COALESCE(sum(p.amount_vnd) FILTER (WHERE p.state='PAID'),0)::text AS "paidPayoutVnd",
        COALESCE(sum(w.amount_vnd),0)::text AS "creditedVnd",
       COALESCE(sum(t.gross_vnd) FILTER (WHERE t.state='REFUNDED'),0)::text AS "refundedVnd"
     FROM public.platform_treasury t LEFT JOIN public.seller_payouts p
       ON p.order_id=t.order_id AND p.state IN ('REQUESTED','PAID')
     LEFT JOIN public.wallet_entries w ON w.sale_order_id=t.order_id`,
  );
  const { rows: orders } = await client.query(
    `SELECT t.*,o.post_id,o.seller_id,o.buyer_id,o.paid_at,r.post_title,p.state AS payout_state,
            t.release_at<=now() AS due,(w.id IS NOT NULL OR t.seller_vnd=0) AS wallet_credited
       FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
       LEFT JOIN public.receipts r ON r.order_id=o.id
       LEFT JOIN public.seller_payouts p ON p.order_id=t.order_id AND p.state IN ('REQUESTED','PAID')
     LEFT JOIN public.wallet_entries w ON w.sale_order_id=t.order_id
      WHERE ($1::uuid IS NULL OR t.order_id=$1)
      ORDER BY o.paid_at DESC,t.order_id DESC LIMIT 26 OFFSET $2`,
    [orderId, offset],
  );
  const { rows: [funds] } = await client.query(
    `SELECT COALESCE((SELECT sum(commission_vnd) FROM public.platform_treasury WHERE state<>'REFUNDED'),0)::text AS "totalVnd",
            COALESCE((SELECT sum(amount_vnd) FROM public.platform_withdrawals),0)::text AS "withdrawnVnd"`,
  );
  return { summary, funds: { ...funds, balanceVnd: String(BigInt(funds.totalVnd) - BigInt(funds.withdrawnVnd)) },
    orders: orders.slice(0, 25), hasNext: orders.length > 25 };
}

export async function withdrawPlatformFunds(client, { actorId, requestId }) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(246810, 21)");
    const { rows: [existing] } = await client.query(
      "SELECT actor_id,amount_vnd FROM public.platform_withdrawals WHERE request_id=$1", [requestId]);
    if (existing) {
      if (existing.actor_id !== actorId) throw problem(409, "Mã yêu cầu đã được sử dụng.");
      await client.query("COMMIT");
      return { amountVnd: existing.amount_vnd, reused: true };
    }
    const { rows: [funds] } = await client.query(
      `SELECT ((SELECT COALESCE(sum(commission_vnd),0) FROM public.platform_treasury WHERE state<>'REFUNDED')
        - (SELECT COALESCE(sum(amount_vnd),0) FROM public.platform_withdrawals))::text AS balance`);
    if (BigInt(funds.balance) <= 0n) throw problem(409, "Không có tiền phí sàn để rút.");
    await client.query("INSERT INTO public.platform_withdrawals(request_id,actor_id,amount_vnd) VALUES($1,$2,$3)",
      [requestId, actorId, funds.balance]);
    await client.query("COMMIT");
    return { amountVnd: funds.balance, reused: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

const transitions = {
  HOLD: ["HELD", "DISPUTED"],
  RESUME: ["DISPUTED", "HELD"],
  SETTLE: ["HELD", "SETTLED"],
  SETTLE_EARLY: ["HELD", "SETTLED"],
  REFUND: ["HELD", "REFUNDED"],
};

export async function changeMarketplaceOrder(client, { orderId, actorId, action, reason }) {
  const [from, to] = transitions[action];
  await client.query("BEGIN");
  try {
    if (action === "REFUND") await client.query("SELECT pg_advisory_xact_lock(246810, 21)");
    const { rows: [order] } = await client.query(
      `SELECT t.state,t.gross_vnd,t.seller_vnd,t.release_at<=now() AS due,o.buyer_id,o.seller_id,o.post_id
         FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
        WHERE t.order_id=$1 FOR UPDATE OF t`,
      [orderId],
    );
    if (!order) throw problem(404, "Không tìm thấy đơn trong đối soát PCK.");
    const settling = to === "SETTLED";
    if (order.state === to && !settling) {
      await client.query("COMMIT");
      return { state: to, reused: true };
    }
    if (order.state !== from && !(settling && order.state === to) && !(action === "REFUND" && ["DISPUTED", "SETTLED"].includes(order.state)))
      throw problem(409, "Trạng thái đơn hiện tại không cho phép thao tác này.");
    if (action === "SETTLE" && order.state === "HELD" && !order.due)
      throw problem(409, "Đơn chưa đến kỳ đối soát.");
    if (settling || action === "REFUND") {
      const { rows: [credit] } = await client.query(
        "SELECT id FROM public.wallet_entries WHERE sale_order_id=$1", [orderId],
      );
      if (action === "REFUND" && credit)
        throw problem(409, "Tiền bán đã vào ví người bán. Cần xử lý thu hồi trước khi hoàn tiền.");
      if (settling) {
        const { rows: [paid] } = await client.query(
          "SELECT id FROM public.seller_payouts WHERE order_id=$1 AND state='PAID'", [orderId],
        );
        if (!credit && !paid && Number(order.seller_vnd) > 0) {
          await client.query(
            "INSERT INTO public.wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING", [order.seller_id],
          );
          const { rows: [wallet] } = await client.query(
            "UPDATE public.wallets SET balance_vnd=balance_vnd+$2 WHERE user_id=$1 AND balance_vnd+$2<=1000000000 RETURNING balance_vnd",
            [order.seller_id, order.seller_vnd],
          );
          if (!wallet) throw problem(409, "Ví người bán đã đạt giới hạn số dư.");
          await client.query(
            `INSERT INTO public.wallet_entries(user_id,kind,amount_vnd,balance_after_vnd,sale_order_id,post_id)
             VALUES($1,'SALE_EARNING',$2,$3,$4,$5)`,
            [order.seller_id, order.seller_vnd, wallet.balance_vnd, orderId, order.post_id],
          );
          await client.query(
            `UPDATE public.seller_payouts SET state='CANCELLED',decided_at=now(),decided_by=$2,
               reason='Tiền bán đã cộng vào ví PCK' WHERE order_id=$1 AND state='REQUESTED'`,
            [orderId, actorId],
          );
        } else if (order.state === to) {
          await client.query("COMMIT");
          return { state: to, reused: true };
        }
      }
    }
    if (action === "REFUND") {
      const { rows: [payout] } = await client.query(
        "SELECT id,state FROM public.seller_payouts WHERE order_id=$1 AND state IN ('REQUESTED','PAID')", [orderId],
      );
      if (payout?.state === "PAID")
        throw problem(409, "Đơn đã chi trả cho người bán. Cần xử lý thu hồi khoản chi trước khi hoàn tiền.");
      if (payout?.state === "REQUESTED") await client.query(
        `UPDATE public.seller_payouts SET state='CANCELLED',decided_at=now(),decided_by=$2,
           reason='Đơn đã hoàn tiền cho người mua' WHERE id=$1`,
        [payout.id, actorId],
      );
      const { rows: [wallet] } = await client.query(
        `UPDATE public.wallets SET balance_vnd=balance_vnd+$2
          WHERE user_id=$1 AND balance_vnd+$2<=1000000000 RETURNING balance_vnd`,
        [order.buyer_id, order.gross_vnd],
      );
      if (!wallet) throw problem(409, "Ví người mua không thể nhận khoản hoàn này do giới hạn số dư.");
      await client.query(
        `INSERT INTO public.wallet_entries(user_id,kind,amount_vnd,balance_after_vnd,refund_order_id,post_id,actor_id)
         VALUES($1,'REFUND',$2,$3,$4,$5,$6)`,
        [order.buyer_id, order.gross_vnd, wallet.balance_vnd, orderId, order.post_id, actorId],
      );
      await client.query("UPDATE public.orders SET status='REFUNDED' WHERE id=$1", [orderId]);
      await client.query("DELETE FROM public.entitlements WHERE source_order_id=$1", [orderId]);
    }
    await client.query("UPDATE public.platform_treasury SET state=$2,updated_at=now() WHERE order_id=$1", [orderId, to]);
    await client.query(
      `INSERT INTO public.payment_events(order_id,provider,event_key,payload)
       VALUES($1,'PCK_MARKETPLACE',$2,$3::jsonb)`,
      [orderId, randomUUID(), JSON.stringify({ action, actorId, from: order.state, to, reason })],
    );
    await client.query("COMMIT");
    return { state: to, reused: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
