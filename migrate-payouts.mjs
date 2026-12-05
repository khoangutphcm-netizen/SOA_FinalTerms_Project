import { readFile } from "node:fs/promises";
import { connect } from "./demo-accounts.mjs";

const client = connect("COMMERCE", { connectionTimeoutMillis: 25000 });
client.on("error", () => {});
try {
  await client.connect();
  await client.query(await readFile(new URL("./migrations/20_commerce_payouts.sql", import.meta.url), "utf8"));
  console.log("Đã cập nhật bảng chi trả người bán trên Neon Commerce.");
} catch (error) {
  console.error("Không cập nhật được bảng chi trả (" + (error.code || "kiểm tra kết nối") + ").");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
