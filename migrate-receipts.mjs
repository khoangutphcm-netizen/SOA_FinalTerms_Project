import { readFile } from "node:fs/promises";
import { connect } from "./demo-accounts.mjs";

let client;
try {
  const sql = await readFile(new URL("./migrations/16_commerce_receipts.sql", import.meta.url), "utf8");
  client = connect("COMMERCE", { connectionTimeoutMillis: 25000 });
  client.on("error", () => {});
  await client.connect();
  await client.query(sql);
  console.log("Đã cập nhật bảng biên nhận trong Commerce DB.");
} catch (error) {
  console.error("Không cập nhật được Commerce DB (" + (error.code || "kiểm tra cấu hình") + ").");
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}
