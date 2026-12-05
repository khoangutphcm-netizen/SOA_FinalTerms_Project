import test from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { deliverReceipt, listReceipts, retryReceipt } from "../commerce-receipts.mjs";
import { sendReceiptEmail } from "../identity-receipts.mjs";
import { topUpWallet } from "../commerce-wallet.mjs";

const receipt = {
  id: "70ca0000-0000-4000-8000-000000000001",
  user_id: "70ca0000-0000-4000-8000-000000000002",
  order_id: "70ca0000-0000-4000-8000-000000000003",
  provider: "PCK_WALLET_TEST",
  amount_vnd: "40000",
  issued_at: "2026-12-05T01:00:00.000Z",
  post_title: "Hoàng hôn",
  claim_token: "70ca0000-0000-4000-8000-000000000004",
};

test("a receipt is committed together with its top-up", async () => {
  for (const shouldFail of [false, true]) {
    const queries = [];
    const client = { async query(sql) {
      queries.push(sql);
      if (sql.startsWith("SELECT balance_vnd")) return { rows: [{ balance_vnd: 0 }] };
      if (shouldFail && sql.includes("INSERT INTO public.receipts")) throw new Error("DB write failed");
      return { rows: [] };
    }};
    const topUp = topUpWallet(client, receipt.user_id, 40000, receipt.id);
    if (shouldFail) await assert.rejects(topUp, /DB write failed/);
    else assert.equal((await topUp).balanceVnd, 40000);
    assert.ok(queries.findIndex((sql) => sql.includes("INSERT INTO public.wallet_entries")) <
      queries.findIndex((sql) => sql.includes("INSERT INTO public.receipts")));
    assert.equal(queries.at(-1), shouldFail ? "ROLLBACK" : "COMMIT");
  }
});

test("receipt queries are scoped to the owner and use bound search values", async () => {
  const client = { async query(sql, params) {
    assert.match(sql, /user_id = \$[12]/);
    assert.equal(params[sql.includes("claim_token") ? 1 : 0], receipt.user_id);
    return { rowCount: 0, rows: [] };
  }};
  assert.deepEqual(await listReceipts(client, receipt.user_id, "Hoàng hôn", 1),
    { receipts: [], page: 1, hasNext: false });
  assert.equal(await retryReceipt(client, receipt.id, receipt.user_id), false);
});

test("email delivery records success, missing address, and retriable failures", async () => {
  for (const [attempts, state, send] of [
    [1, "SENT", async () => ({ sent: true, email: "verified@example.test" })],
    [1, "NO_EMAIL", async () => ({ sent: false })],
    [2, "PENDING", async () => { throw new Error("SMTP offline"); }],
    [5, "FAILED", async () => { throw new Error("SMTP offline"); }],
  ]) {
    let result;
    let claimed = false;
    const client = { async query(sql, params) {
      if (sql.includes("SKIP LOCKED")) {
        claimed = true;
        return { rows: [{ ...receipt, attempts }] };
      }
      if (params?.length === 5) result = params;
      return { rows: [] };
    }};
    const withDb = (work) => work(client);
    assert.equal(await deliverReceipt(withDb, async (job) => {
      assert.equal(claimed, true);
      assert.equal(job.id, receipt.id);
      return send();
    }), true);
    assert.deepEqual(result.slice(0, 3), [receipt.id, receipt.claim_token, state]);
    assert.equal(result[4], 2 ** (attempts - 1));
  }
});

test("Identity emails a receipt to the verified account address", async (t) => {
  const query = async (sql, args) => {
    assert.match(sql, /email_verified_at IS NOT NULL/);
    assert.deepEqual(args, [receipt.user_id]);
    return [{ email_normalized: "verified@example.test" }];
  };
  const previous = process.env.SMTP_URL;
  process.env.SMTP_URL = "smtps://pck%40example.test:test@smtp.example.test:465";
  t.after(() => {
    if (previous === undefined) delete process.env.SMTP_URL;
    else process.env.SMTP_URL = previous;
  });
  t.mock.method(nodemailer, "createTransport", () => ({
    async sendMail(message) {
      assert.equal(message.to, "verified@example.test");
      assert.match(message.subject, /mua tác phẩm/);
      assert.ok(message.text.includes(receipt.order_id));
      assert.ok(message.text.includes(receipt.post_title));
      assert.ok(message.messageId.includes(receipt.id));
      return { accepted: [message.to] };
    },
    close() {},
  }));
  assert.deepEqual(await sendReceiptEmail(query, receipt), { sent: true, email: "verified@example.test" });
  assert.deepEqual(await sendReceiptEmail(async () => [], receipt), { sent: false });
});
