const maxAttempts = 5;
const pageSize = 25;

export async function listReceipts(client, userId, search, page) {
  const { rows } = await client.query(
    `SELECT id,user_id,order_id,wallet_entry_id,provider,provider_reference,amount_vnd,post_title,
            issued_at,email_state,recipient_email,sent_at,
            (SELECT status FROM public.orders WHERE id=receipts.order_id) AS order_status
       FROM public.receipts
      WHERE ($1::uuid IS NULL OR user_id = $1)
        AND ($2 = '' OR strpos(lower(concat_ws(' ', id, order_id, wallet_entry_id,
             user_id, recipient_email, provider_reference, post_title)), lower($2)) > 0)
      ORDER BY issued_at DESC,id DESC LIMIT $3 OFFSET $4`,
    [userId, search, pageSize + 1, (page - 1) * pageSize],
  );
  return { receipts: rows.slice(0, pageSize), page, hasNext: rows.length > pageSize };
}

export async function retryReceipt(client, id, userId) {
  const { rowCount } = await client.query(
    `UPDATE public.receipts
        SET email_state = 'PENDING', attempts = 0, next_attempt_at = now(), claim_token = NULL
      WHERE id = $1 AND ($2::uuid IS NULL OR user_id = $2)
        AND email_state IN ('FAILED', 'NO_EMAIL')`,
    [id, userId],
  );
  return rowCount === 1;
}

export async function deliverReceipt(withDb, sendEmail) {
  const receipt = await withDb(async (client) => {
    // Expired leases are reclaimable even if a process stopped mid-delivery.
    await client.query(
      `UPDATE public.receipts SET email_state='FAILED', claim_token=NULL
        WHERE email_state='PENDING' AND next_attempt_at<=now() AND attempts >= $1`,
      [maxAttempts],
    );
    const { rows: [job] } = await client.query(
      `WITH candidate AS (
         SELECT id FROM public.receipts WHERE email_state='PENDING'
          AND next_attempt_at<=now() AND attempts<$1
          ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE public.receipts r SET attempts=r.attempts+1, claim_token=gen_random_uuid(),
         next_attempt_at=now()+interval '5 minutes'
       FROM candidate WHERE r.id=candidate.id
       RETURNING r.id,r.user_id,r.order_id,r.wallet_entry_id,r.provider,r.amount_vnd,
                 r.post_title,r.issued_at,r.attempts,r.claim_token`,
      [maxAttempts],
    );
    return job;
  });
  if (!receipt) return false;

  let state;
  let email = null;
  try {
    const result = await sendEmail(receipt);
    state = result.sent ? "SENT" : "NO_EMAIL";
    email = result.email || null;
  } catch {
    state = receipt.attempts >= maxAttempts ? "FAILED" : "PENDING";
  }
  await withDb((client) => client.query(
    `UPDATE public.receipts SET email_state=$3, recipient_email=$4,
       sent_at=CASE WHEN $3='SENT' THEN now() END, claim_token=NULL,
       next_attempt_at=now()+($5::int * interval '1 minute')
     WHERE id=$1 AND claim_token=$2`,
    [receipt.id, receipt.claim_token, state, email, 2 ** (receipt.attempts - 1)],
  ));
  return true;
}
