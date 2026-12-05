import { readFile } from "node:fs/promises";
import { connect } from "./demo-accounts.mjs";
import { archivePurchasedPosts } from "./content-purchase-archive.mjs";

const commerce = connect("COMMERCE", { connectionTimeoutMillis: 25000 });
const content = connect("CONTENT", { connectionTimeoutMillis: 25000 });
commerce.on("error", () => {});
content.on("error", () => {});
try {
  await Promise.all([commerce.connect(), content.connect()]);
  const sql = await readFile(new URL("./migrations/17_content_purchase_archive.sql", import.meta.url), "utf8");
  await content.query(sql);
  const { rows } = await commerce.query("SELECT DISTINCT post_id FROM public.entitlements ORDER BY post_id");
  for (let i = 0; i < rows.length; i += 100)
    await archivePurchasedPosts(content, rows.slice(i, i + 100).map(({ post_id }) => post_id));
  console.log("Đã cập nhật kho tác phẩm đã mua cho dữ liệu hiện có.");
} catch (error) {
  console.error("Không cập nhật được kho tác phẩm đã mua (" + (error.code || "kiểm tra kết nối") + ").");
  process.exitCode = 1;
} finally {
  await Promise.allSettled([commerce.end(), content.end()]);
}
