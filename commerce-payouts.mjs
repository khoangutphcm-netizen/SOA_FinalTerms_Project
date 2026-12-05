const problem = (status, message) => Object.assign(new Error(message), { status });
const pageSize = 25;

export async function sellerPayouts(client, sellerId, page) {
  const { rows } = await client.query(
    `SELECT t.order_id,t.seller_vnd AS amount_vnd,o.post_id,o.paid_at,r.post_title,
       COALESCE(p.state,'AVAILABLE') AS state,p.id,p.reference,p.requested_at,p.decided_at,p.reason,
       t.state='SETTLED' AND (p.id IS NULL OR p.state='CANCELLED') AS can_request
     FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
     LEFT JOIN public.receipts r ON r.order_id=t.order_id
     LEFT JOIN LATERAL (
       SELECT * FROM public.seller_payouts s WHERE s.order_id=t.order_id
       ORDER BY s.requested_at DESC,s.id DESC LIMIT 1
     ) p ON true
     WHERE o.seller_id=$1 AND t.seller_vnd>0 AND (t.state='SETTLED' OR p.id IS NOT NULL)
     ORDER BY COALESCE(p.requested_at,o.paid_at) DESC,t.order_id DESC LIMIT $2 OFFSET $3`,
    [sellerId, pageSize + 1, (page - 1) * pageSize],
  );
  return { payouts: rows.slice(0, pageSize), page, hasNext: rows.length > pageSize };
}

export async function adminPayouts(client, page, payoutId = null) {
  const { rows } = await client.query(
    `SELECT p.*,o.post_id,r.post_title FROM public.seller_payouts p
       JOIN public.orders o ON o.id=p.order_id LEFT JOIN public.receipts r ON r.order_id=p.order_id
      WHERE ($1::uuid IS NULL OR p.id=$1)
      ORDER BY (p.state='REQUESTED') DESC,p.requested_at DESC,p.id DESC LIMIT $2 OFFSET $3`,
    [payoutId, pageSize + 1, (page - 1) * pageSize],
  );
  return { payouts: rows.slice(0, pageSize), page, hasNext: rows.length > pageSize };
}

async function payoutEvent(client, orderId, payoutId, event, data) {
  await client.query(
    "INSERT INTO public.payment_events(order_id,provider,event_key,payload) VALUES ($1,'PCK_PAYOUT_TEST',$2,$3::jsonb)",
    [orderId, event + ":" + payoutId, JSON.stringify({ payoutId, event, ...data })],
  );
}

export async function requestPayout(client, { orderId, sellerId }) {
  await client.query("BEGIN");
  try {
    const { rows: [order] } = await client.query(
      `SELECT t.state,t.seller_vnd FROM public.platform_treasury t JOIN public.orders o ON o.id=t.order_id
        WHERE t.order_id=$1 AND o.seller_id=$2 FOR UPDATE OF t`,
      [orderId, sellerId],
    );
    if (!order) throw problem(404, "Không tìm thấy khoản tiền bán của bạn.");
    if (order.state !== "SETTLED" || Number(order.seller_vnd) <= 0)
      throw problem(409, "Khoản tiền bán hiện chưa thể yêu cầu chi trả.");
    const { rows: [existing] } = await client.query(
      "SELECT id,state FROM public.seller_payouts WHERE order_id=$1 AND state IN ('REQUESTED','PAID')",
      [orderId],
    );
    if (existing) {
      await client.query("COMMIT");
      return { ...existing, reused: true };
    }
    const { rows: [payout] } = await client.query(
      "INSERT INTO public.seller_payouts(order_id,seller_id,amount_vnd) VALUES($1,$2,$3) RETURNING id,state",
      [orderId, sellerId, order.seller_vnd],
    );
    await payoutEvent(client, orderId, payout.id, "REQUESTED", { sellerId, amountVnd: order.seller_vnd });
    await client.query("COMMIT");
    return payout;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function decidePayout(client, { payoutId, actorId, action, reason }) {
  const state = action === "APPROVE" ? "PAID" : "CANCELLED";
  const reference = state === "PAID" ? "pck-payout-demo:" + payoutId : null;
  await client.query("BEGIN");
  try {
    // Lock the same treasury row that refund locks before reading the payout.
    const { rows: [treasury] } = await client.query(
      `SELECT t.order_id,t.state FROM public.platform_treasury t JOIN public.seller_payouts p ON p.order_id=t.order_id
        WHERE p.id=$1 FOR UPDATE OF t`,
      [payoutId],
    );
    if (!treasury) throw problem(404, "Không tìm thấy yêu cầu chi trả.");
    const { rows: [payout] } = await client.query(
      "SELECT state,reference,amount_vnd FROM public.seller_payouts WHERE id=$1", [payoutId],
    );
    if (payout.state === state) {
      await client.query("COMMIT");
      return { state, reference: payout.reference, reused: true };
    }
    if (payout.state !== "REQUESTED" || (state === "PAID" && treasury.state !== "SETTLED"))
      throw problem(409, "Yêu cầu hiện không thể thực hiện thao tác này.");
    await client.query(
      "UPDATE public.seller_payouts SET state=$2,reference=$3,decided_at=now(),decided_by=$4,reason=$5 WHERE id=$1",
      [payoutId, state, reference, actorId, reason],
    );
    await payoutEvent(client, treasury.order_id, payoutId, state, { actorId, reason, reference, amountVnd: payout.amount_vnd });
    await client.query("COMMIT");
    return { state, reference };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
