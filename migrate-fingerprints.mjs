import { readFile } from "node:fs/promises";
import { connect } from "./demo-accounts.mjs";
import { indexPublishedFingerprints } from "./content-fingerprints.mjs";

const client = connect("CONTENT", { connectionTimeoutMillis: 25000 });
client.on("error", () => {});
try {
  const sql = await readFile(new URL("./migrations/18_content_fingerprints.sql", import.meta.url), "utf8");
  await client.connect();
  await client.query(sql);
  const { indexed, exactOnly } = await indexPublishedFingerprints(client);
  console.log(`Đã thêm dấu vân tay cho ${indexed} tệp. Ảnh cũ chỉ tính được SHA-256 do lỗi đọc: ${exactOnly}.`);
} catch (error) {
  console.error("Không cập nhật được dấu vân tay (" + (error.code || error.status || "kiểm tra kết nối") + ").");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
