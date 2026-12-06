export const money = (value) =>
  (typeof value === "string" && /^-?\d+$/.test(value)
    ? BigInt(value)
    : Number(value)
  ).toLocaleString("vi-VN") + " ₫";
export const coverSource = (post) => post.cover_id
  ? "/api/demo/" + (post.cover_is_preview ? "preview/" : "media/") + encodeURIComponent(post.cover_id)
  : "";
const date = (value) =>
  value
    ? new Date(value).toLocaleString("vi-VN", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "-";

const receiptEmailState = {
  PENDING: "Chờ gửi email",
  SENT: "Đã gửi email",
  FAILED: "Gửi email thất bại",
  NO_EMAIL: "Chưa có email đã xác minh",
  HISTORICAL: "Biên nhận đối chiếu lịch sử",
};
const receiptMethods = {
  STRIPE_TEST: "Stripe Sandbox",
  PCK_WALLET_TEST: "Ví PCK demo",
  PCK_TOP_UP_TEST: "Nạp thử PCK",
  LEGACY: "Giao dịch lịch sử",
};

export async function receiptsPage({ api, esc }, params, admin = false) {
  const q = (params.get("q") || "").slice(0, 120);
  const route = admin ? "admin/receipts" : "account/receipts";
  const endpoint = admin ? "admin-receipts" : "receipts";
  const { receipts, page, hasNext } = await api(endpoint + "?" + new URLSearchParams({
    q, page: params.get("page") || "1",
  }));
  const pageLink = (number) => "#" + route + "?" + new URLSearchParams({ q, page: number });
  const items = receipts.map((entry) => {
    const retry = ["FAILED", "NO_EMAIL"].includes(entry.email_state);
    return `<li class="surface receipt-record">
      <div class="receipt-record-heading"><div><h3>${entry.order_id ? "Mua tác phẩm" : "Nạp ví"}</h3>
      <p class="muted">${esc(receiptMethods[entry.provider])} · ${esc(date(entry.issued_at))}</p></div>
      <strong>${money(entry.amount_vnd)}</strong></div>
      ${entry.post_title ? `<p>${esc(entry.post_title)}</p>` : ""}
      <details><summary>Mã biên nhận và đối chiếu</summary>
      <dl><dt>Mã biên nhận</dt><dd>${esc(entry.id)}</dd>
      <dt>${entry.order_id ? "Mã đơn" : "Mã giao dịch ví"}</dt><dd>${esc(entry.order_id || entry.wallet_entry_id)}</dd>
      ${entry.provider_reference ? `<dt>Tham chiếu thanh toán</dt><dd>${esc(entry.provider_reference)}</dd>` : ""}
      ${admin ? `<dt>Mã người dùng</dt><dd>${esc(entry.user_id)}</dd>` : ""}
      ${entry.recipient_email ? `<dt>Email nhận</dt><dd>${esc(entry.recipient_email)}</dd>` : ""}
      ${entry.sent_at ? `<dt>Thời điểm gửi</dt><dd>${esc(date(entry.sent_at))}</dd>` : ""}
      </dl></details>
      <div class="receipt-record-footer"><span>${entry.order_status === "REFUNDED" ? "Đã hoàn tiền về ví · " : ""}${esc(receiptEmailState[entry.email_state])}</span>
      ${retry ? `<form data-receipt-retry="${esc(entry.id)}" data-receipt-endpoint="${endpoint}">
        <button class="btn light" type="submit">Gửi lại email</button><p role="status"></p></form>` : ""}</div>
      </li>`;
  }).join("");
  return `<section aria-label="Biên nhận giao dịch">
    <form class="surface receipt-search" data-receipt-search="${route}" role="search">
      <label>Tìm biên nhận<input name="q" type="search" maxlength="120" value="${esc(q)}"
        placeholder="${admin ? "Mã giao dịch, người dùng hoặc email" : "Mã giao dịch hoặc tên tác phẩm"}"></label>
      <button class="btn dark" type="submit">Tìm</button>
    </form>
    ${items ? `<ul class="receipt-list">${items}</ul>` : '<p class="muted">Không có biên nhận phù hợp.</p>'}
    ${page > 1 || hasNext ? `<nav class="admin-account-pager" aria-label="Trang biên nhận">
      ${page > 1 ? `<a class="btn light" href="${esc(pageLink(page - 1))}">Trang trước</a>` : ""}
      <span>Trang ${page}</span>
      ${hasNext ? `<a class="btn light" href="${esc(pageLink(page + 1))}">Trang sau</a>` : ""}
    </nav>` : ""}</section>`;
}

export function avatar({ id, alias, avatarVersion }, esc) {
  const initial = Array.from(String(alias || "P").trim())[0] || "P";
  return `<span class="user-avatar" aria-hidden="true"><span>${esc(initial.toLocaleUpperCase("vi"))}</span>
    ${id && avatarVersion ? `<img src="/api/demo/avatar/${encodeURIComponent(id)}?v=${encodeURIComponent(avatarVersion)}" alt="" loading="lazy">` : ""}</span>`;
}

export function profilePage(profile, esc, accountActions) {
  return `<form id="profile-form" class="surface edit-form profile-editor">
    <div class="profile-avatar-line">${avatar(profile, esc)}
      <div><strong>${esc(profile.alias)}</strong><p class="muted">Ảnh đại diện hiển thị trên tác phẩm và bình luận.</p></div>
    </div>
    <label>Đổi ảnh đại diện<input name="avatar" type="file" accept="image/jpeg,image/png,image/webp"></label>
    ${profile.avatarVersion ? '<label class="check"><input type="checkbox" name="removeAvatar"> Bỏ ảnh đại diện</label>' : ""}
    <label>Tên hiển thị<input name="displayName" maxlength="80" required value="${esc(profile.alias)}"></label>
    <label>Giới thiệu<textarea name="bio" maxlength="240" rows="3">${esc(profile.bio)}</textarea></label>
    <div class="button-row"><button class="btn dark" type="submit">Lưu hồ sơ</button>${accountActions}</div>
    <p role="status" class="muted"></p>
  </form>`;
}

export async function avatarPayload(file) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 8 * 1024 * 1024
  ) {
    throw new Error("Chọn ảnh JPG, PNG hoặc WebP tối đa 8 MiB.");
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Không đọc được ảnh đã chọn.");
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const side = Math.min(bitmap.width, bitmap.height);
    const paint = canvas.getContext("2d", { alpha: false });
    paint.fillStyle = "#ffffff";
    paint.fillRect(0, 0, 256, 256);
    paint.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      256,
      256,
    );
    const jpg = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
    if (!jpg || jpg.length > 131072)
      throw new Error("Ảnh đã chọn không thể thu nhỏ đủ. Hãy thử ảnh khác.");
    return jpg;
  } finally {
    bitmap.close();
  }
}

export function walletPage(wallet, esc, returnPost, stripeStatus) {
  const { min, max } = wallet.topUpLimits ?? { min: 20000, max: 1000000 };
  const ledger = wallet.history
    .map((entry) => {
      const label = {
        TOP_UP: "Nạp ví",
        ADMIN_CREDIT: "Quản trị viên cộng tiền",
        ADMIN_DEBIT: "Quản trị viên giảm số dư",
        PURCHASE: "Mua tác phẩm",
        SALE_EARNING: "Thu từ bán tác phẩm",
        REFUND: "Hoàn tiền đơn mua",
      }[entry.kind];
      const credit = Number(entry.amount_vnd) > 0;
      return `<li><div><strong>${esc(label)}</strong>${entry.post_title ? `<span>${esc(entry.post_title)}</span>` : ""}<span>${esc(date(entry.created_at))}</span></div>
      <div><strong class="${credit ? "wallet-credit" : ""}">${credit ? "+" : "−"}${money(Math.abs(Number(entry.amount_vnd)))}</strong>
      <span>Còn ${money(entry.balance_after_vnd)}</span></div></li>`;
    })
    .join("");
  return `<div class="surface wallet-panel">
    <div><h2>Số dư mua tác phẩm</h2><strong class="wallet-amount">${money(wallet.balanceVnd)}</strong>
      <p class="muted">Chỉ dùng để mua thử trên PCK.</p></div>
    <form id="wallet-topup-form" class="wallet-topup">
      <label>Số tiền nạp (₫)<input type="number" name="amount" inputmode="numeric" min="${min}" max="${max}" step="1" placeholder="Ví dụ: 75000" required aria-describedby="wallet-topup-range">
        <small id="wallet-topup-range" class="muted">${money(min)} – ${money(max)}</small></label>
      <div class="button-row"><button type="submit" class="btn dark">Nạp thử qua Stripe</button></div><p role="status" class="muted"></p>
    </form>
    ${stripeStatus === "success" ? '<p class="wallet-stripe-status muted" role="status">Đã quay lại từ Stripe. Số dư cập nhật sau khi PCK nhận được xác nhận thanh toán. Hãy tải lại trang để kiểm tra.</p>' : stripeStatus === "cancel" ? '<p class="wallet-stripe-status muted" role="status">Bạn đã hủy thanh toán Stripe.</p>' : ""}
    ${returnPost ? `<a href="#post/${encodeURIComponent(returnPost)}">Quay lại tác phẩm</a>` : ""}
  </div><div class="stats" aria-label="Đối soát tiền bán">
    <div class="surface"><strong>${money(wallet.pendingVnd ?? 0)}</strong><span>Tiền bán chờ đối soát</span></div>
    <div class="surface"><strong>${money(wallet.settledVnd ?? 0)}</strong><span>Có thể yêu cầu chi trả</span></div>
    <div class="surface"><strong>${money(wallet.requestedPayoutVnd ?? 0)}</strong><span>Đang chờ admin duyệt</span></div>
    <div class="surface"><strong>${money(wallet.paidPayoutVnd ?? 0)}</strong><span>Đã chi trả demo</span></div>
    ${wallet.nextReleaseAt ? `<div class="surface"><strong>${esc(date(wallet.nextReleaseAt))}</strong><span>Kỳ gần nhất có thể đối soát</span></div>` : ""}
  </div><div class="button-row"><a class="btn light" href="#account/payouts">Chi trả tiền bán</a></div>
    <section class="surface wallet-history"><h2>Lịch sử giao dịch</h2>
    ${ledger ? `<ul>${ledger}</ul>` : '<p class="muted">Chưa có giao dịch số dư.</p>'}</section>`;
}

const payoutLabels = {
  AVAILABLE: "Có thể yêu cầu chi trả",
  REQUESTED: "Chờ admin duyệt",
  PAID: "Đã chi trả demo",
  CANCELLED: "Yêu cầu đã đóng",
};

export async function payoutsPage({ api, esc }, params, admin = false) {
  const route = admin ? "admin/payouts" : "account/payouts";
  const { payouts, page, hasNext } = await api((admin ? "admin-payouts" : "payouts") +
    "?" + new URLSearchParams({ page: params.get("page") || "1" }));
  const items = payouts.map((payout) => `<li class="surface receipt-record">
    <div class="receipt-record-heading">
      <div><h3>${esc(payout.post_title || "Tác phẩm đã bán")}</h3>
      <p class="muted">${esc(payoutLabels[payout.state])}</p></div>
      <strong>${money(payout.amount_vnd)}</strong>
    </div>
    <dl><dt>Mã đơn</dt><dd>${esc(payout.order_id)}</dd>
    ${admin ? `<dt>Người bán</dt><dd>${esc(payout.seller_id)}</dd>` : ""}
    ${payout.id ? `<dt>Mã yêu cầu</dt><dd>${esc(payout.id)}</dd>` : ""}
    ${payout.reference ? `<dt>Mã chi trả demo</dt><dd>${esc(payout.reference)}</dd>` : ""}
    ${payout.requested_at ? `<dt>Ngày yêu cầu</dt><dd>${esc(date(payout.requested_at))}</dd>` : ""}
    ${payout.reason ? `<dt>Ghi chú xử lý</dt><dd>${esc(payout.reason)}</dd>` : ""}</dl>
    ${admin && payout.state === "REQUESTED" ? `<form class="receipt-search" data-payout-decision="${esc(payout.id)}">
      <label>Thao tác<select name="action"><option value="APPROVE">Duyệt chi trả demo</option>
      <option value="REJECT">Từ chối yêu cầu</option></select></label>
      <label>Lý do<input name="reason" maxlength="400" required></label>
      <button class="btn dark" type="submit">Xác nhận</button><p role="status"></p>
    </form>` : ""}
    ${!admin && payout.can_request ? `<form data-payout-request="${esc(payout.order_id)}">
      <button class="btn dark" type="submit">Yêu cầu chi trả</button><p role="status"></p>
    </form>` : ""}
  </li>`).join("");
  const pageLink = (index) => `#${route}?page=${index}`;
  return `<section aria-label="Chi trả demo">
    <p class="muted">Khoản chi được ghi nhận trong môi trường demo của PCK.</p>
    ${items ? `<ul class="receipt-list">${items}</ul>` : '<p class="muted">Chưa có khoản chi trả phù hợp.</p>'}
    ${page > 1 || hasNext ? `<nav class="admin-account-pager" aria-label="Trang chi trả">
      ${page > 1 ? `<a class="btn light" href="${pageLink(page - 1)}">Trang trước</a>` : ""}
      <span>Trang ${page}</span>
      ${hasNext ? `<a class="btn light" href="${pageLink(page + 1)}">Trang sau</a>` : ""}
    </nav>` : ""}
  </section>`;
}

const reportDate = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeZone: "Asia/Ho_Chi_Minh",
});

export function revenuePage(report, esc, postLink) {
  const { period, year, month, sort, q, summary } = report;
  const options = (choices, selected) =>
    choices
      .map(
        ([value, label]) =>
          `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`,
      )
      .join("");
  const periodLabel =
    period === "all"
      ? "Toàn thời gian"
      : period === "year"
        ? `Năm ${year}`
        : `Tháng ${month}/${year}`;
  return `<section class="account-revenue" aria-labelledby="seller-sales-title">
    <div class="surface seller-sales-summary">
      <div><h2 id="seller-sales-title">Doanh thu</h2><p class="muted">${periodLabel} | Đơn đã thanh toán</p></div>
      <dl class="seller-sales-totals">
        <div><dt>Phần người bán cả kỳ sau phí</dt><dd>${money(summary.revenueVnd)}</dd></div>
        <div><dt>Lượt bán</dt><dd>${summary.paidCount.toLocaleString("vi-VN")}</dd></div>
      </dl>
      <form id="revenue-period" class="revenue-filters revenue-period" aria-label="Chọn kỳ báo cáo">
      <label>Kỳ báo cáo<select name="period">${options(
        [
          ["month", "Theo tháng"],
          ["year", "Theo năm"],
          ["all", "Toàn thời gian"],
        ],
        period,
      )}</select></label>
      <label${period !== "month" ? " hidden" : ""}>Tháng<select name="month"${period !== "month" ? " disabled" : ""}>${options(
        Array.from({ length: 12 }, (_, i) => [i + 1, `Tháng ${i + 1}`]),
        month,
      )}</select></label>
      <label${period === "all" ? " hidden" : ""}>Năm<input type="number" name="year" required value="${year}" min="1000" max="9998" inputmode="numeric"${period === "all" ? " disabled" : ""}></label>
      <button class="btn dark" type="submit">Áp dụng</button>
      </form>
    </div>
    <form id="revenue-filters" class="revenue-filters revenue-toolbar" role="search" aria-label="Tìm tác phẩm đã bán">
      <label class="revenue-search">Tìm tác phẩm<input type="search" name="q" maxlength="100" value="${esc(q)}" placeholder="Nhập tên ảnh hoặc video" aria-controls="revenue-results"></label>
      <label>Sắp xếp<select name="sort">${options(
        [
          ["revenue-desc", "Doanh thu cao nhất"],
          ["revenue-asc", "Doanh thu thấp nhất"],
          ["sold", "Bán nhiều nhất"],
          ["recent", "Bán gần đây nhất"],
        ],
        sort,
      )}</select></label>
    </form>
    <p id="revenue-status" class="muted" role="status"></p>
    <div id="revenue-results">${revenueResults(report, esc, postLink)}</div>
  </section>`;
}

export function revenueResults(
  { period, year, month, sort, q, page, lastPage, posts },
  esc,
  postLink,
) {
  const pageLink = (target) =>
    "#account/revenue?" +
    new URLSearchParams({ period, year, month, sort, q, page: target });
  return `${
    posts.length
      ? `<div class="surface revenue-table-wrap">
      <table class="revenue-table" aria-label="Doanh thu theo tác phẩm">
        <thead><tr><th scope="col">Tác phẩm</th><th scope="col">Lượt bán</th>
          <th scope="col">Doanh thu</th><th scope="col" class="revenue-date">Bán gần nhất</th></tr></thead>
        <tbody>${posts.map((post) => {
          const latest = reportDate.format(new Date(post.lastSoldAt));
          const thumb = `<span class="revenue-thumb" aria-hidden="true">
            ${post.cover_id ? `<img src="${coverSource(post)}?thumbnail=1" alt="" loading="lazy">` : ""}
            ${post.cover_kind === "VIDEO" ? '<span class="revenue-video">Video</span>' : ""}
          </span>`;
            const title = `<span class="revenue-work-title">${esc(post.title)}</span>`;
            const work = post.canOpen
              ? `<a class="revenue-work" href="${postLink(post)}">${thumb}${title}</a>`
              : `<span class="revenue-work">${thumb}${title}</span>`;
            return `<tr><th scope="row">${work}<span class="revenue-mobile-date">Bán gần nhất ${latest}</span></th>
            <td>${post.paidCount.toLocaleString("vi-VN")}</td><td>${money(post.revenueVnd)}</td>
            <td class="revenue-date">${latest}</td></tr>`;
          })
          .join("")}</tbody>
      </table>
    </div>`
      : `<p class="surface revenue-empty muted">${q ? "Không tìm thấy tác phẩm đã bán khớp tên trong kỳ này." : "Bạn chưa có giao dịch bán tác phẩm trong kỳ này."}</p>`
  }
    ${
      lastPage > 1
        ? `<nav class="revenue-pagination" aria-label="Trang báo cáo">
      ${page > 1 ? `<a class="btn light" href="${esc(pageLink(page - 1))}">Trang trước</a>` : ""}
      <span>Trang ${page}/${lastPage}</span>
      ${page < lastPage ? `<a class="btn light" href="${esc(pageLink(page + 1))}">Trang sau</a>` : ""}
    </nav>`
        : ""
    }`;
}

const downloadLabels = {
  READY: "Có thể tải",
  PARTIAL: "Một số tệp không khả dụng",
  UNAVAILABLE: "Không khả dụng",
};
const searchText = (value) =>
  String(value)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLocaleLowerCase("vi")
    .trim();

export function purchaseLibrary(posts, esc, postLink) {
  if (!posts.length) return '<p class="empty">Bạn chưa mua tác phẩm nào.</p>';
  const items = posts
    .map((post) => {
      const purchase = post.purchase;
      const cover =
        purchase.canOpen && post.cover_id
          ? `<img src="${coverSource(post)}?thumbnail=1" alt="" loading="lazy">`
          : "";
      return `<li class="purchase-row" data-purchase-title="${esc(searchText(post.title))}" data-download-state="${esc(purchase.downloadState)}" data-purchased-at="${new Date(purchase.purchasedAt).getTime()}" data-purchase-amount="${Number(purchase.amountVnd)}">
      <div class="purchase-cover"><span>Tác phẩm</span>${cover}</div><div>
      <strong>${esc(post.title)}</strong><span class="purchase-state">${esc(downloadLabels[purchase.downloadState])}</span>
      ${purchase.archived ? "<span>Đã rút khỏi kho công khai</span>" : ""}</div>
      <div><span>${esc(date(purchase.purchasedAt))}</span><strong>${money(purchase.amountVnd)}</strong></div>
      ${purchase.canOpen ? `<a class="btn light" href="${esc(postLink(post))}">Xem chi tiết</a>` : ""}
      ${purchase.files?.length ? `<details class="purchase-archived-files"><summary>Tải tệp đã mua (${purchase.files.length})</summary>
        <ul>${purchase.files.map(({ filename, url }) =>
          `<li><a href="${esc(url)}" download="${esc(filename)}">${esc(filename)}</a></li>`).join("")}</ul></details>` : ""}
    </li>`;
    })
    .join("");
  return `<section class="purchase-library"><form id="purchase-filter" role="search" aria-label="Tìm trong Đã mua">
    <input type="search" name="q" aria-label="Tìm trong Đã mua" placeholder="Tìm theo tên tác phẩm…" maxlength="100">
    <select name="availability" aria-label="Trạng thái tải"><option value="">Mọi trạng thái tải</option>
    ${Object.entries(downloadLabels)
      .map(([key, label]) => `<option value="${key}">${label}</option>`)
      .join("")}</select>
    <select name="sort" aria-label="Sắp xếp"><option value="new">Mua gần đây</option><option value="old">Mua lâu nhất</option>
    <option value="high">Giá cao đến thấp</option><option value="low">Giá thấp đến cao</option></select>
  </form><p class="muted" data-purchase-count role="status">${posts.length} tác phẩm đã mua.</p>
  <ul class="surface purchase-list">${items}</ul><p class="empty" data-no-purchases hidden>Không tìm thấy tác phẩm phù hợp.</p></section>`;
}

export function filterPurchases(form) {
  const text = searchText(form.elements.q.value);
  const state = form.elements.availability.value;
  const section = form.closest(".purchase-library");
  const list = section.querySelector(".purchase-list");
  const items = Array.from(list.children);
  const sort = form.elements.sort.value;
  const byDate = (a, b) =>
    Number(b.dataset.purchasedAt) - Number(a.dataset.purchasedAt);
  const byAmount = (a, b) =>
    Number(b.dataset.purchaseAmount) - Number(a.dataset.purchaseAmount);
  const compare = {
    new: byDate,
    old: (a, b) => byDate(b, a),
    high: (a, b) => byAmount(a, b) || byDate(a, b),
    low: (a, b) => byAmount(b, a) || byDate(a, b),
  };
  if (list.dataset.sort !== sort) {
    list.append(...items.sort(compare[sort]));
    list.dataset.sort = sort;
  }
  let total = 0;
  for (const item of items) {
    const visible =
      item.dataset.purchaseTitle.includes(text) &&
      (!state || state === item.dataset.downloadState);
    item.hidden = !visible;
    if (visible) total += 1;
  }
  list.hidden = !total;
  section.querySelector("[data-no-purchases]").hidden = Boolean(total);
  section.querySelector("[data-purchase-count]").textContent =
    `Hiển thị ${total} tác phẩm.`;
}
