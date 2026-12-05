import test from "node:test";
import assert from "node:assert/strict";
import { decidePayout, requestPayout } from "../commerce-payouts.mjs";
import { changeMarketplaceOrder } from "../commerce-marketplace.mjs";
import { handleCatalog } from "../demo-catalog.mjs";

test("seller request uses the settled amount and reuses an active request", async () => {
  let payout;
  let inserts = 0;
  const client = { async query(sql, args) {
    if (sql.includes("FOR UPDATE OF t")) {
      assert.deepEqual(args, ["order", "seller"]);
      return { rows: [{ state: "SETTLED", seller_vnd: "80000" }] };
    }
    if (sql.startsWith("SELECT id,state")) return { rows: payout ? [payout] : [] };
    if (sql.startsWith("INSERT INTO public.seller_payouts")) {
      assert.deepEqual(args, ["order", "seller", "80000"]);
      inserts++;
      payout = { id: "payout-1", state: "REQUESTED" };
      return { rows: [payout] };
    }
    return { rows: [] };
  }};
  const input = { orderId: "order", sellerId: "seller" };
  assert.equal((await requestPayout(client, input)).state, "REQUESTED");
  assert.equal((await requestPayout(client, input)).reused, true);
  assert.equal(inserts, 1);
});

test("admin approval writes one payout reference and does not pay twice", async () => {
  let payout = { state: "REQUESTED", amount_vnd: "80000" };
  let auditEntries = 0;
  const client = { async query(sql, params) {
    if (sql.includes("FOR UPDATE OF t")) return { rows: [{ order_id: "order", state: "SETTLED" }] };
    if (sql.startsWith("SELECT state,reference")) return { rows: [payout] };
    if (sql.startsWith("UPDATE public.seller_payouts"))
      payout = { ...payout, state: params[1], reference: params[2] };
    if (sql.includes("INSERT INTO public.payment_events")) auditEntries++;
    return { rows: [] };
  }};
  const input = { payoutId: "payout-1", actorId: "admin", action: "APPROVE", reason: "Đối chiếu xong" };
  assert.equal((await decidePayout(client, input)).reference, "pck-payout-demo:payout-1");
  assert.equal((await decidePayout(client, input)).reused, true);
  assert.equal(auditEntries, 1);
});

test("refunds close pending payout requests and guard completed payouts", async () => {
  for (const state of ["REQUESTED", "PAID"]) {
    const calls = [];
    const client = { async query(sql) {
      calls.push(sql);
      if (sql.includes("FOR UPDATE OF t")) return { rows: [{ state: "SETTLED", buyer_id: "buyer", post_id: "post", gross_vnd: "100000" }] };
      if (sql.startsWith("SELECT id,state")) return { rows: [{ id: "payout", state }] };
      if (sql.startsWith("UPDATE public.wallets")) return { rows: [{ balance_vnd: "100000" }] };
      return { rows: [] };
    }};
    const refund = changeMarketplaceOrder(client, { orderId: "order", actorId: "admin", action: "REFUND", reason: "Test" });
    if (state === "PAID") {
      await assert.rejects(refund, { status: 409 });
      assert.equal(calls.some((sql) => sql.startsWith("UPDATE public.wallets")), false);
    } else {
      assert.equal((await refund).state, "REFUNDED");
      assert.ok(calls.some((sql) => sql.includes("UPDATE public.seller_payouts SET state='CANCELLED'")));
    }
  }
});

test("public payout routes check the session and admin role", async () => {
  for (const method of ["GET", "POST"]) {
    for (const [path, caller, expected] of [
      ["/api/demo/payouts", null, 401],
      ["/api/demo/admin-payouts", { id: "buyer", role: "USER" }, 403],
    ]) {
      const result = await handleCatalog({ url: path, method }, {}, path, (_, status) => status, caller, async () => ({}));
      assert.equal(result, expected);
    }
  }
});
