export const galleryInterval = 10_000;

export function galleryCycleItems(media) {
  return media.flatMap((file, index) =>
    ["IMAGE", "VIDEO"].includes(file.kind) && (file.url || file.previewUrl)
      ? [index]
      : [],
  );
}

export function galleryFrame(media, i, { empty, esc, kindNames, showOriginal }) {
  if (!media.length) return empty("Chưa có tệp để hiển thị.");
  const m = media[i];
  let view = "<span>Tệp hiện không khả dụng</span>";
  const original = Boolean(m.url && (!m.previewUrl || (showOriginal ?? true)));
  const source = original ? m.url : m.previewUrl;
  if (source && m.kind === "VIDEO")
    view = `<video src="${esc(source)}" controls ${original ? "" : 'controlslist="nodownload" data-protected-preview draggable="false"'} playsinline preload="metadata"></video>`;
  else if (source && m.kind === "IMAGE") {
    const image = `<img src="${esc(source)}" alt="${esc(m.filename)}" ${original ? "" : 'draggable="false"'}>`;
    view = !original && m.premium
      ? `<div class="premium-preview-photo" data-protected-preview>${image}<span class="media-shield" aria-hidden="true"></span></div>`
      : image;
  }
  const state = original ? "Bản gốc" : source
    ? (m.premium ? "Bản xem trước Premium" : "Bản xem trước")
    : "Tệp hiện không khả dụng";
  const toggle = m.url && m.previewUrl
    ? `<button type="button" class="btn light" data-gallery-original="${!original}">${original ? "Bản xem trước" : "Xem bản gốc"}</button>`
    : "";
  const arrows =
    media.length > 1
      ? [
          ["back", "Tệp trước", "m15 6-6 6 6 6"],
          ["forward", "Tệp tiếp theo", "m9 6 6 6-6 6"],
        ]
          .map(
            ([direction, label, path]) =>
              `<button type="button" class="gallery-arrow gallery-arrow-${direction}" data-gallery-step="${direction}" aria-label="${label}" title="${label}"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></button>`,
          )
          .join("")
      : "";
  const loading = source && ["IMAGE", "VIDEO"].includes(m.kind)
    ? '<span class="media-loading" role="status">Đang tải…</span>'
    : "";
  return `<div class="gallery-player"><div class="preview media-stage">${view}${loading}</div>${arrows}</div>
    <div class="detail-file"><div><span>Tệp ${i + 1}/${media.length} | ${kindNames[m.kind] || "Tệp"}</span>
    <strong>${esc(m.filename)}</strong><span>${state}</span></div>
    <div class="button-row">${toggle}${m.url ? `<a class="btn primary" href="${esc(m.url)}" download="${esc(m.filename)}">Tải bản gốc</a>` : ""}</div></div>`;
}

export function galleryStrip(media, selected, { esc, kindNames, autoCycle }) {
  const cycleButton =
    galleryCycleItems(media).length > 1
      ? `<button type="button" class="btn light" data-action="cycle" aria-pressed="${autoCycle}">${autoCycle ? "Dừng tự chuyển" : "Tự chuyển mỗi 10 giây"}</button>`
      : "";
  const thumbnails = media
    .map((file, index) => {
      const kind = kindNames[file.kind] || "Tệp";
      const video = file.kind === "VIDEO";
      const clip = video ? file.clipUrl || file.previewUrl : null;
      const source = file.previewUrl || clip || file.url;
      const label = `${kind} ${index + 1}: ${file.filename}${file.locked ? " | Premium" : ""}`;
      return `<button type="button" class="gallery-thumb" data-media="${index}"${file.locked && source ? " data-protected-preview" : ""} ${clip ? `data-clip="${esc(clip)}"` : ""} aria-pressed="${index === selected}" aria-label="${esc(label)}" title="${esc(label)}">
      <span class="gallery-thumb-empty" aria-hidden="true">${source ? kind : "Chưa có bản xem trước"}</span>
      ${source ? `<img class="gallery-thumb-poster" src="${esc(source + "?thumbnail=1")}" ${file.kind === "IMAGE" ? `data-fallback="${esc(source)}"` : ""} alt="" loading="lazy">` : ""}
      ${video ? '<span class="gallery-thumb-play" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>' : ""}
      ${file.locked ? '<span class="gallery-thumb-tier" aria-hidden="true">Premium</span>' : ""}
      ${file.locked && source ? '<span class="media-shield" aria-hidden="true"></span>' : ""}
    </button>`;
    })
    .join("");
  return `<div class="gallery-strip-heading"><strong>Tệp trong tác phẩm</strong>${cycleButton}</div>
    <div class="media-thumbs" role="group" aria-label="Chọn tệp trong tác phẩm">${thumbnails}</div>`;
}
