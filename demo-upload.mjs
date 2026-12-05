import { createHash, randomBytes, randomUUID } from "node:crypto";
import { connect } from "./demo-accounts.mjs";
import { callService } from "./internal-services.mjs";
import { imageFingerprint, makePreview, previewKeyPrefix } from "./media-preview.mjs";
import { originalExists, withDb } from "./content-shared.mjs";
import { adminAccountMetrics } from "./content-admin.mjs";
import { commerce } from "./commerce-client.mjs";
import {
  handleCatalog,
  problem,
  setPostGenre,
} from "./demo-catalog.mjs";

const sessions = new Map();
const signInsInProgress = new Set();
const hour = 60 * 60 * 1000;
const maxFile = 10 * 1024 * 1024;
const maxTotal = 40 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function revokeAccountSessions(id) {
  for (const [token, session] of sessions)
    if (session.id === id) sessions.delete(token);
  for (const revoked of signInsInProgress) revoked.add(id);
}
const signatures = {
  jpg: [
    "image/jpeg",
    (b) => b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255,
  ],
  png: [
    "image/png",
    (b) => b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
  ],
  mp4: [
    "video/mp4",
    (b) => b.length >= 12 && b.toString("ascii", 4, 8) === "ftyp",
  ],
};
signatures.jpeg = signatures.jpg;

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function saveUpload(
  userId,
  { title, description, genreId, price, autoCycle, files, draftId, revision },
) {
  for (const file of files) {
    if (file.id) continue;
    const video = file.extension === "mp4";
    if (!video) file.fingerprint = await imageFingerprint(file.bytes);
    file.previewBytes = await makePreview(file.bytes, video, video && file.premium ? file.previewStart : 0, file.premium);
    if (!video) file.previewFingerprint = await imageFingerprint(file.previewBytes);
  }
  const client = connect("CONTENT");
  try {
    await client.connect();
    await client.query("BEGIN");
    let post;
    const byId = new Map();
    if (draftId) {
      const {
        rows: [draft],
      } = await client.query(
        "SELECT id,status,xmin::text AS revision FROM public.posts WHERE id=$1 AND author_id=$2 FOR UPDATE",
        [draftId, userId],
      );
      if (!draft) throw problem(404, "Không tìm thấy tác phẩm của bạn.");
      if (draft.status !== "DRAFT" || draft.revision !== revision)
        throw problem(409, "Bản nháp đã thay đổi. Hãy tải lại trang trước khi lưu.");
      post = draft;
      const retained = files.filter((file) => file.id).map((file) => file.id);
      const { rows: existing } = await client.query(
        `
        SELECT a.id,a.size_bytes,a.original_key,a.preview_key,a.preview_start_seconds,f.kind,
          o.asset_id IS NOT NULL AS original_present, v.asset_id IS NOT NULL AS preview_present
        FROM public.assets a JOIN public.asset_formats f ON f.id=a.format_id
        LEFT JOIN public.asset_blobs o ON o.asset_id=a.id AND o.variant='ORIGINAL' AND o.object_key=a.original_key
        LEFT JOIN public.asset_blobs v ON v.asset_id=a.id AND v.variant='PREVIEW' AND v.object_key=a.preview_key
        WHERE a.post_id=$1 AND a.id=ANY($2::uuid[]) AND a.status='READY'`,
        [draftId, retained],
      );
      if (existing.length !== retained.length)
        throw problem(400, "Một tệp giữ lại không thuộc bản nháp này.");
      if (existing.some((file) => !file.original_present))
        throw problem(409, "Một tệp giữ lại chưa có trên Neon. Hãy thay tệp đó trong bản nháp.");
      for (const file of existing) byId.set(file.id, file);
      const size = files.reduce(
        (total, file) =>
          total +
          (file.id ? Number(byId.get(file.id).size_bytes) : file.bytes.length),
        0,
      );
      if (size > maxTotal) throw problem(413, "Tổng dung lượng tối đa 40 MiB.");
      await client.query("SET CONSTRAINTS ALL DEFERRED");
      await client.query(
        "DELETE FROM public.assets WHERE post_id=$1 AND NOT (id=ANY($2::uuid[]))",
        [draftId, retained],
      );
    }
    const { rows: formats } = await client.query(
      "SELECT id,extension,mime_type FROM public.asset_formats WHERE enabled",
    );
    const formatIds = new Map(
      formats.map((f) => [f.extension + " " + f.mime_type, f.id]),
    );
    if (files.some((f) => !f.id && !formatIds.has(f.extension + " " + f.mime)))
      return null;
    if (draftId) {
      await client.query(
        "UPDATE public.posts SET title=$2,description=$3,price_vnd=$4,auto_cycle=$5 WHERE id=$1",
        [draftId, title, description, price, autoCycle],
      );
    } else {
      const {
        rows: [created],
      } = await client.query(
        "INSERT INTO public.posts (author_id,title,description,price_vnd,auto_cycle) VALUES ($1,$2,$3,$4,$5) RETURNING id,status",
        [userId, title, description, price, autoCycle],
      );
      post = created;
    }
    await setPostGenre(client, post.id, genreId);
    if (files.some((file) => file.fingerprint))
      await client.query("SELECT pg_advisory_xact_lock(246810, 17)");
    const assetIds = [];
    for (const [index, file] of files.entries()) {
      const purpose = price > 0 && !file.premium ? "PROMO" : "FULL";
      const existing = byId.get(file.id);
      const video = existing
        ? existing.kind === "VIDEO"
        : file.extension === "mp4";
      const start = video && file.premium ? file.previewStart : 0;
      const original = existing?.original_key ?? "neon/" + randomUUID() + "." + file.extension;
      let previewBytes = file.previewBytes;
      let previewFingerprint = file.previewFingerprint;
      let preview = existing?.preview_key;
      const prefix = previewKeyPrefix(file.premium);
      if (!existing?.preview_present || !preview?.startsWith(prefix) || existing.preview_start_seconds !== start) {
        if (existing) {
          const { rows: [blob] } = await client.query(
            "SELECT body FROM public.asset_blobs WHERE asset_id=$1 AND variant='ORIGINAL' AND object_key=$2",
            [file.id, original],
          );
          previewBytes = await makePreview(blob.body, video, start, file.premium);
          if (!video) previewFingerprint = await imageFingerprint(previewBytes);
        }
        preview = prefix + randomUUID() + (video ? ".mp4" : ".jpg");
      }
      if (file.fingerprint) {
        const digest = createHash("sha256").update(file.bytes).digest();
        const { rowCount } = await client.query(
          `SELECT 1 FROM public.asset_blobs
           WHERE sha256(body)=$1
             OR (bit_count($2::bit(128)) BETWEEN 12 AND 116
                 AND bit_count(image_fingerprint # $2::bit(128)) <= 8)
           LIMIT 1`,
          [digest, file.fingerprint],
        );
        if (rowCount) throw problem(409, "Ảnh này trùng hoặc quá giống ảnh đã có trên PCK.");
      }
      let assetId = file.id;
      if (file.id) {
        await client.query(
          "UPDATE public.assets SET position=$2,purpose=$3,preview_key=$4,preview_start_seconds=$5 WHERE id=$1",
          [file.id, index + 1, purpose, preview, start],
        );
      } else {
        const {
          rows: [asset],
        } = await client.query(
          `INSERT INTO public.assets (post_id,format_id,original_key,filename,size_bytes,position,purpose,preview_key,preview_start_seconds,status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'READY') RETURNING id`,
          [
            post.id,
            formatIds.get(file.extension + " " + file.mime),
            original,
            file.name,
            file.bytes.length,
            index + 1,
            purpose,
            preview,
            start,
          ],
        );
        assetId = asset.id;
        await client.query(
          `INSERT INTO public.asset_blobs (asset_id,variant,object_key,body,image_fingerprint)
           VALUES ($1,'ORIGINAL',$2,$3,$4)`,
          [assetId, original, file.bytes, file.fingerprint ?? null],
        );
      }
      if (previewBytes) await client.query(
        `INSERT INTO public.asset_blobs (asset_id,variant,object_key,body,image_fingerprint)
         VALUES ($1,'PREVIEW',$2,$3,$4)
         ON CONFLICT (asset_id,variant) DO UPDATE SET object_key=excluded.object_key,
           body=excluded.body,thumbnail=NULL,image_fingerprint=excluded.image_fingerprint`,
        [assetId, preview, previewBytes, previewFingerprint ?? null],
      );
      assetIds.push(assetId);
    }
    await client.query("COMMIT");
    return {
      postId: post.id,
      assetId: assetIds[0],
      assetIds,
      status: post.status,
    };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

async function readJson(req, limit = 16384) {
  const bytes = await body(req, limit);
  try {
    if (bytes) return JSON.parse(bytes.toString("utf8"));
  } catch {}
  return null;
}

async function authorSales(postIds) {
  const sales = new Map();
  // Batches of 100 UUIDs fit within Commerce's JSON body limit.
  for (let i = 0; i < postIds.length; i += 100) {
    const rows = await commerce("/sales/by-post", { postIds: postIds.slice(i, i + 100) });
    for (const { post_id, paidCount, revenueVnd } of rows)
      sales.set(post_id, { paidCount, revenueVnd });
  }
  return sales;
}

export async function handleDemo(req, res, path, send) {
  const media =
    /^\/api\/demo\/(media|preview|avatar)\//.test(path) && req.method === "GET";
  if (!media && req.headers["x-pck-demo"] !== "1")
    return send(res, 403, { message: "Yêu cầu không hợp lệ." });
  const cookieName = "pck_demo";
  const cookieSettings =
    "; Path=/api/demo; HttpOnly; SameSite=Lax;" +
    (process.env.PCK_SECURE_COOKIE === "1" ? " Secure;" : "") +
    " Max-Age=";
  const token = (req.headers.cookie || "").match(
    /(?:^|;\s*)pck_demo=([\w-]+)/,
  )?.[1];
  const session = sessions.get(token);
  const active = session && session.expires > Date.now() ? session : null;
  if (path.startsWith("/api/demo/avatar/") && req.method === "GET") {
    const userId = path.slice("/api/demo/avatar/".length);
    if (!uuid.test(userId)) return send(res, 404, { message: "Không tìm thấy ảnh đại diện." });
    try {
      const actorId = active?.role === "ADMIN" ? active.id : null;
      const { jpeg } = await callService("IDENTITY", "avatar", { userId, actorId });
      const image = Buffer.from(jpeg, "base64");
      res.writeHead(200, {
        "Content-Type": "image/jpeg", "Content-Length": image.length,
        "Cache-Control": actorId ? "private, no-store" : "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      }).end(image);
    } catch (error) {
      return send(res, error.status || 503, { message: "Không tải được ảnh đại diện." });
    }
    return;
  }
  const draftId = path.startsWith("/api/demo/edit-draft/")
    ? path.split("/").at(-1)
    : null;
  if (draftId && !uuid.test(draftId))
    return send(res, 404, { message: "Không tìm thấy bản nháp." });
  const accountsPath = "/api/demo/admin-accounts";
  const accountPath = path.startsWith(accountsPath + "/") ? path.slice(accountsPath.length + 1) : null;
  const walletEdit = accountPath?.endsWith("/balance");
  const accountId = walletEdit ? accountPath.slice(0, -"/balance".length) : accountPath;
  const managesAccounts = path === accountsPath || accountId !== null;
  if (managesAccounts && active?.role !== "ADMIN")
    return send(res, 403, { message: "Chỉ quản trị viên có thể thực hiện thao tác này." });
  const method = draftId
    ? "PUT"
    : managesAccounts ? (accountId === null ? "GET" : walletEdit ? "POST" : "PUT")
    : {
        "/api/demo/session": "GET",
        "/api/demo/profile": req.method === "PUT" ? "PUT" : "GET",
        "/api/demo/posts": "GET",
        "/api/demo/login": "POST",
        "/api/demo/register": "POST",
        "/api/demo/verify": "POST",
        "/api/demo/resend": "POST",
        "/api/demo/logout": "POST",
        "/api/demo/upload": "POST",
      }[path];
  if (!method) return handleCatalog(req, res, path, send, active, readJson);
  if (req.method !== method)
    return send(res, 405, { message: "Phương thức không hợp lệ." });
  try {
    if (path === "/api/demo/session") {
      return send(res, 200, {
        user: active ? { id: active.id, alias: active.alias, role: active.role, avatarVersion: active.avatarVersion } : null,
      });
    }
    if (path === "/api/demo/logout") {
      sessions.delete(token);
      res.setHeader("Set-Cookie", cookieName + "=" + cookieSettings + "0");
      return send(res, 200, { user: null });
    }
    if (managesAccounts) {
      if (accountId === null) {
        const search = new URL(req.url, "http://localhost").searchParams;
        const result = await callService("IDENTITY", "admin-accounts", {
          actorId: active.id,
          q: search.get("q")?.slice(0, 100),
          status: search.get("status"),
          role: search.get("role"),
          page: Number(search.get("page")),
        });
        return send(res, 200, await adminAccountMetrics(result));
      }
      const input = await readJson(req);
      if (walletEdit) {
        if (!uuid.test(accountId) ||
            ![input?.balance, input?.expectedBalance].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000) ||
            typeof input.requestId !== "string" || !uuid.test(input.requestId))
          return send(res, 400, { message: "Nhập số dư demo hợp lệ." });
        const { id } = await callService("IDENTITY", "admin-wallet-recipient", { actorId: active.id, accountId });
        const result = await commerce("/admin/wallet-balance", {
          buyerId: id, actorId: active.id, balance: input.balance, expectedBalance: input.expectedBalance, requestId: input.requestId,
        });
        return send(res, 200, result);
      }
      if (!uuid.test(accountId) || typeof input?.disabled !== "boolean")
        return send(res, 400, { message: "Tài khoản hoặc thao tác không hợp lệ." });
      const id = accountId.toLowerCase();
      try {
        const account = await callService("IDENTITY", "admin-account-status", {
          actorId: active.id, accountId: id, disabled: input.disabled,
        });
        if (input.disabled) revokeAccountSessions(id);
        return send(res, 200, account);
      } catch (error) {
        // A missing Identity response may arrive after it committed the status change.
        if (input.disabled && error.status >= 500) revokeAccountSessions(id);
        throw error;
      }
    }
    if (
      [
        "/api/demo/login",
        "/api/demo/register",
        "/api/demo/verify",
        "/api/demo/resend",
      ].includes(path)
    ) {
      const bytes = await body(req, 4096);
      if (!bytes) return send(res, 413, { message: "Yêu cầu quá lớn." });
      let login;
      try {
        login = JSON.parse(bytes.toString("utf8"));
      } catch {}
      const operation = path.split("/").at(-1);
      if (operation !== "login") {
        const result = await callService("IDENTITY", operation, login ?? {}, {
          timeoutMs: operation === "register" || operation === "resend" ? 60000 : 25000,
        });
        return send(res, 200, result);
      }
      const revoked = new Set();
      signInsInProgress.add(revoked);
      let user;
      try {
        user = await callService("IDENTITY", "login", login ?? {});
      } finally {
        signInsInProgress.delete(revoked);
      }
      if (!user || revoked.has(user.id))
        return send(res, 401, {
          message: "Tài khoản hoặc mật khẩu không đúng.",
        });
      for (const [key, session] of sessions)
        if (session.expires <= Date.now()) sessions.delete(key);
      sessions.delete(token);
      const newToken = randomBytes(32).toString("base64url");
      sessions.set(newToken, {
        id: user.id,
        alias: user.alias,
        role: user.role,
        avatarVersion: user.avatarVersion,
        expires: Date.now() + hour,
      });
      res.setHeader(
        "Set-Cookie",
        cookieName + "=" + newToken + cookieSettings + "3600",
      );
      return send(res, 200, { id:user.id, role:user.role, alias:user.alias, avatarVersion:user.avatarVersion });
    }
    if (!active)
      return send(res, 401, { message: "Hãy đăng nhập bằng tài khoản demo." });
    if (path === "/api/demo/profile") {
      const save = req.method === "PUT";
      const input = save ? await readJson(req, 140000) : {};
      if (!input) return send(res, 400, { message: "Thông tin hồ sơ không hợp lệ hoặc ảnh quá lớn." });
      const profile = await callService("IDENTITY", save ? "profile-save" : "profile", { ...input, userId: active.id });
      // Refresh the visible name and avatar in concurrent sessions for this account.
      for (const existing of sessions.values()) {
        if (existing.id === active.id) {
          existing.alias = profile.alias;
          existing.avatarVersion = profile.avatarVersion;
        }
      }
      return send(res, 200, profile);
    }
    if (path === "/api/demo/posts") {
      const params = new URL(req.url, "http://localhost").searchParams;
      const keyword = (params.get("q") || "").trim().slice(0, 100);
      const includeSummary = params.get("summary") === "1";
      const { posts, postIds } = await withDb("CONTENT", async client => {
        const { rows: posts } = await client.query(
          `
          SELECT p.id,p.title,p.status,p.withdrawn_at,p.moderation_state,
            cover.id AS cover_id,cover.kind AS cover_kind
          FROM public.posts p
          LEFT JOIN LATERAL (
            SELECT a.id,f.kind FROM public.assets a
            JOIN public.asset_formats f ON f.id=a.format_id
            WHERE a.post_id=p.id AND a.status='READY' AND f.kind IN ('IMAGE','VIDEO')
              AND ${originalExists}
              AND p.moderation_state<>'TAKEN_DOWN'
              AND (p.status IN ('DRAFT','PUBLISHED') OR p.withdrawn_at IS NOT NULL OR p.moderation_state='TEMP_HIDDEN')
            ORDER BY a.position LIMIT 1
          ) cover ON true
          WHERE p.author_id=$1
            AND ($2='' OR strpos(lower(p.title),lower($2))>0 OR strpos(lower(p.description),lower($2))>0)
          ORDER BY p.created_at DESC,p.id LIMIT 50`,
          [active.id, keyword],
        );
        const owned = includeSummary
          ? (await client.query("SELECT id FROM public.posts WHERE author_id=$1", [active.id])).rows
          : posts;
        return { posts, postIds: owned.map(post => post.id) };
      });
      const byPost = await authorSales(postIds).catch(() => null);
      const response = {
        posts: posts.map(post => ({
          ...post,
          sales: byPost ? byPost.get(post.id) ?? { paidCount: 0, revenueVnd: "0" } : null,
        })),
      };
      if (includeSummary) {
        let paidCount = 0, revenueVnd = 0n;
        for (const sales of byPost?.values() ?? []) {
          paidCount += sales.paidCount;
          revenueVnd += BigInt(sales.revenueVnd);
        }
        response.salesSummary = byPost ? { paidCount, revenueVnd: revenueVnd.toString() } : null;
      }
      return send(res, 200, response);
    }
    if (path !== "/api/demo/upload" && !draftId)
      return send(res, 404, { message: "Không tìm thấy API." });
    if (
      !(req.headers["content-type"] || "").startsWith("multipart/form-data;")
    ) {
      return send(res, 415, { message: "Hãy sử dụng biểu mẫu tải tệp." });
    }
    const bytes = await body(req, maxTotal + 65536);
    if (!bytes)
      return send(res, 413, { message: "Tổng dung lượng tối đa 40 MiB." });
    let form;
    try {
      form = await new Response(bytes, {
        headers: { "Content-Type": req.headers["content-type"] },
      }).formData();
    } catch {
      return send(res, 400, { message: "Biểu mẫu tải tệp không hợp lệ." });
    }
    const title = form.get("title")?.toString().trim();
    const description = form.get("description")?.toString().trim() || "";
    const genreId = form.get("genre")?.toString() || "";
    const uploads = form.getAll("file");
    let entries = uploads.map((_, upload) => ({ upload }));
    if (draftId) {
      try {
        entries = JSON.parse(form.get("entries"));
      } catch {
        entries = null;
      }
      const valid =
        Array.isArray(entries) &&
        entries.length <= 8 &&
        entries.every(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            ((typeof entry.id === "string" &&
              uuid.test(entry.id) &&
              entry.upload === undefined) ||
              (Number.isInteger(entry.upload) &&
                Boolean(uploads[entry.upload]) &&
                entry.id === undefined)),
        );
      if (
        !valid ||
        new Set(entries.map((entry) => entry.id || entry.upload)).size !==
          entries.length ||
        entries.filter((entry) => !entry.id).length !== uploads.length
      ) {
        return send(res, 400, {
          message: "Danh sách tệp chỉnh sửa không hợp lệ.",
        });
      }
    }
    const cover = Number(form.get("cover") ?? 0);
    const price = Number(form.get("price") ?? 0);
    const marked = form.getAll("premiumIndex");
    const premiumIndexes = new Set(marked.map(Number));
    if (
      !title ||
      title.length > 100 ||
      !entries.length ||
      entries.length > 8 ||
      uploads.some((file) => !(file instanceof File) || !file.size) ||
      !Number.isInteger(cover) ||
      !entries[cover] ||
      !Number.isInteger(price) ||
      price < 0 ||
      price > 100000000
    ) {
      return send(res, 400, {
        message: "Kiểm tra tiêu đề, 1–8 tệp, ảnh đại diện và giá.",
      });
    }
    if (
      uploads.some((file) => file.size > maxFile) ||
      uploads.reduce((sum, file) => sum + file.size, 0) > maxTotal
    ) {
      return send(res, 413, {
        message: "Mỗi tệp tối đa 10 MiB và mỗi tác phẩm tối đa 40 MiB.",
      });
    }
    if (
      marked.some(
        (index) =>
          typeof index !== "string" ||
          !/^\d+$/.test(index) ||
          !entries[Number(index)],
      ) ||
      premiumIndexes.size !== marked.length
    ) {
      return send(res, 400, { message: "Danh sách tệp Premium không hợp lệ." });
    }
    if (premiumIndexes.has(cover)) {
      return send(res, 400, {
        message:
          "Tệp đại diện phải công khai. Chọn tệp khác làm đại diện trước khi khóa tệp này.",
      });
    }
    if (premiumIndexes.size && !price)
      return send(res, 400, {
        message: "Nhập giá mua một lần cho các tệp Premium.",
      });
    if (price > 0 && price < 10)
      return send(res, 400, { message: "Giá Premium tối thiểu là 10 ₫." });
    if (price && !premiumIndexes.size)
      return send(res, 400, {
        message: "Chọn ít nhất một tệp Premium trước khi đặt giá.",
      });
    if (
      description.length > 1000 ||
      (genreId &&
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(genreId))
    ) {
      return send(res, 400, { message: "Mô tả hoặc thể loại không hợp lệ." });
    }
    const files = [];
    const order = [...entries.keys()].filter((index) => index !== cover);
    order.unshift(cover);
    for (const index of order) {
      const entry = entries[index];
      const premium = premiumIndexes.has(index);
      const rawStart = form.get("previewStart:" + index) ?? "0";
      const previewStart = Number(rawStart);
      if (
        typeof rawStart !== "string" ||
        !/^\d+$/.test(rawStart) ||
        previewStart > 86400
      ) {
        return send(res, 400, {
          message: "Thời điểm bắt đầu bản xem trước phải là số nguyên từ 0 đến 86400 giây.",
        });
      }
      if (entry.id) {
        files.push({ id: entry.id, premium, previewStart });
        continue;
      }
      const file = uploads[entry.upload];
      const extension = file.name.split(".").pop().toLowerCase();
      const bytes = Buffer.from(await file.arrayBuffer());
      const format =
        Object.hasOwn(signatures, extension) && signatures[extension];
      if (!format || !format[1](bytes))
        return send(res, 415, {
          message: "Chỉ nhận JPG, PNG hoặc MP4 hợp lệ.",
        });
      files.push({
        extension,
        mime: format[0],
        name: file.name.slice(0, 180),
        bytes,
        premium,
        previewStart,
      });
    }
    const result = await saveUpload(active.id, {
      title,
      description,
      genreId,
      price,
      autoCycle: form.get("autoCycle") === "on",
      files,
      draftId,
      revision: form.get("revision"),
    });
    return result
      ? send(res, draftId ? 200 : 201, result)
      : send(res, 415, {
          message: "Định dạng hoặc thể loại chưa được bật trong Content DB.",
        });
  } catch (error) {
    return send(res, error.status || 503, {
      message: error.status
        ? error.message
        : "Không xử lý được yêu cầu. Kiểm tra DB và cấu hình demo.",
    });
  }
}
