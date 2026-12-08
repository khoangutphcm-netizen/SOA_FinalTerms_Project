import test from "node:test";
import assert from "node:assert/strict";
import { changeMarketplaceOrder, marketplaceSplit, recordMarketplaceSplit } from "../commerce-marketplace.mjs";
import { handleCatalog } from "../demo-catalog.mjs";

test("marketplace splits the purchase into seller payable, net fee and tax", async () => {
  assert.deepEqual(marketplaceSplit(100000), { commission: "20000", tax: "1818", seller: "80000" });
  for (const gross of [1, 2, 3, 13, 39999, 100000000]) {
    const { commission, tax, seller } = marketplaceSplit(gross);
    assert.equal(Number(commission) + Number(seller), gross);
    assert.ok(Number(commission) > 0 && Number(tax) <= Number(commission));
  }
  await recordMarketplaceSplit({ query(sql, args) {
    assert.match(sql, /14 days/);
    assert.deepEqual(args, ["order", 100000, 2000, 1000, "20000", "1818", "80000"]);
  }}, "order", 100000);
});

function ledger(initialState, due) {
  let state = initialState;
  const statements = [];
  let credit;
  let sellerBalance = 50000;
  const client = { async query(sql, args) {
    statements.push(sql);
    if (sql.includes("FOR UPDATE OF t"))
      return { rows: [{ state, due, buyer_id:"buyer", seller_id:"seller", post_id:"post", gross_vnd:"20000", seller_vnd:"16000" }] };
    if (sql.includes("WHERE sale_order_id")) return { rows: credit ? [credit] : [] };
    if (sql.includes("UPDATE public.wallets")) {
      if (args[0] === "seller") sellerBalance += Number(args[1]);
      return { rows: [{ balance_vnd: String(sellerBalance) }] };
    }
    if (sql.includes("'SALE_EARNING'")) credit = args;
    if (sql.includes("UPDATE public.platform_treasury")) state = args[1];
    return { rows: [] };
  }};
  return { client, statements, credit: () => credit };
}

const input = { orderId:"order", actorId:"admin", reason:"Đối soát thử nghiệm" };
test("settlement blocks early and disputed orders", async () => {
  for (const [state, due] of [["HELD", false],["DISPUTED", true]]) {
    const { client, statements } = ledger(state, due);
    await assert.rejects(changeMarketplaceOrder(client, { ...input, action:"SETTLE" }), { status:409 });
    assert.equal(statements.at(-1), "ROLLBACK");
  }
});

test("admin approval advances a held order before its due date", async () => {
  const { client, statements, credit } = ledger("HELD", false);
  const early = { ...input, action:"SETTLE_EARLY" };
  assert.equal((await changeMarketplaceOrder(client, early)).state, "SETTLED");
  assert.equal((await changeMarketplaceOrder(client, early)).reused, true);
  assert.equal(statements.filter((sql) => sql.includes("UPDATE public.platform_treasury")).length, 1);
  assert.deepEqual(credit(), ["seller", "16000", "66000", "order", "post"]);
  await assert.rejects(changeMarketplaceOrder(client, { ...input, action:"REFUND" }), { status:409 });
  const disputed = ledger("DISPUTED", false);
  await assert.rejects(changeMarketplaceOrder(disputed.client, early), { status:409 });
});

test("previously settled orders are credited once on the next settlement pass", async () => {
  const { client, credit } = ledger("SETTLED", false);
  const settle = { ...input, action: "SETTLE", actorId: null };
  assert.equal((await changeMarketplaceOrder(client, settle)).reused, false);
  assert.deepEqual(credit(), ["seller", "16000", "66000", "order", "post"]);
  assert.equal((await changeMarketplaceOrder(client, settle)).reused, true);
});

test("refund credits the buyer and revokes the entitlement once", async () => {
  const { client, statements } = ledger("SETTLED", true);
  await changeMarketplaceOrder(client, { ...input, action:"REFUND" });
  assert.equal((await changeMarketplaceOrder(client, { ...input, action:"REFUND" })).reused, true);
  assert.equal(statements.filter((sql) => sql.includes("UPDATE public.wallets")).length, 1);
  assert.equal(statements.filter((sql) => sql.includes("DELETE FROM public.entitlements")).length, 1);
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO public.wallet_entries")));
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO public.payment_events")));
});

test("marketplace routes require an admin session", async () => {
  const path="/api/demo/admin-marketplace";
  for (const method of ["GET","POST"]) {
    const result = await handleCatalog({url:path,method}, {}, path, (_, status) => status,
      { id:"regular-user", role:"USER" }, async () => ({}));
    assert.equal(result,403);
  }
});
