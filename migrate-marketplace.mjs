import { readFile } from "node:fs/promises";
import { connect } from "./demo-accounts.mjs";

const client = connect("COMMERCE", { connectionTimeoutMillis: 25000 });
client.on("error", () => {});
try {
  const sql = await readFile(new URL("./migrations/19_commerce_marketplace.sql", import.meta.url), "utf8");
  await client.connect();
  await client.query(sql);
  console.log("Đã cập nhật phí sàn và đối soát trên Commerce DB.");
} catch (error) {
  console.error("Không cập nhật được Commerce DB (" + (error.code || "kiểm tra kết nối") + ").");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
