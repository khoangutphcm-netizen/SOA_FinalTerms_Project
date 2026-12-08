import nodemailer from "nodemailer";
import { smtpSettings } from "./identity-handlers.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Ho_Chi_Minh",
});
const currency = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });

const htmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => htmlEntities[char]);
const lookup = "Để đối chiếu, mở Tài khoản → Biên nhận trên PCK.";
const sandboxNotice = "Biên nhận giao dịch thử nghiệm.";

function receiptHtml(subject, heading, amount, details) {
  const rows = details.map(([label, value]) => `
    <tr><td style="padding:12px 0;border-bottom:1px solid #dce4dd;">
      <div style="font-size:13px;color:#496054;">${escapeHtml(label)}</div>
      <div style="padding-top:4px;font-size:15px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(value)}</div>
    </td></tr>`).join("");

  return `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#eff3ee;color:#192d24;font-family:Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#eff3ee">
<tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff"
    style="max-width:560px;border:1px solid #dce4dd;border-radius:14px;">
    <tr><td bgcolor="#17382a" style="padding:24px;border-radius:13px 13px 0 0;color:#ffffff;">
      <div style="font-size:24px;font-weight:bold;letter-spacing:-0.5px;">PCK<span style="color:#dbef9e;">.</span></div>
      <h1 style="margin:18px 0 6px;font-size:22px;line-height:1.3;">${escapeHtml(heading)}</h1>
      <div style="font-size:34px;font-weight:bold;color:#dbef9e;line-height:1.2;">${escapeHtml(amount)}</div>
    </td></tr>
    <tr><td style="padding:20px 24px 24px;">
      <h2 style="margin:0;font-size:17px;line-height:1.4;">Chi tiết giao dịch</h2>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows}</table>
      <p style="margin:20px 0 6px;font-size:14px;line-height:1.55;">${lookup}</p>
      <p style="margin:0;font-size:13px;line-height:1.55;color:#496054;">${sandboxNotice}</p>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;
}

export async function sendReceiptEmail(query, receipt) {
  const { id, user_id, order_id, wallet_entry_id, provider, provider_reference,
    amount_vnd, post_title, issued_at } = receipt;
  const amount = Number(amount_vnd);
  const issued = new Date(issued_at);
  if (![id, user_id, order_id || wallet_entry_id].every((value) => uuid.test(value)) ||
      !Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(issued.getTime()))
    throw Object.assign(new Error("Biên nhận không hợp lệ."), { status: 400 });

  const [recipient] = await query(
    `SELECT email_normalized FROM public.users WHERE id=$1 AND email_verified_at IS NOT NULL
      AND email_normalized NOT LIKE '%.invalid'`,
    [user_id],
  );
  if (!recipient) return { sent: false };

  const smtp = smtpSettings();
  const transport = nodemailer.createTransport({
    ...smtp.options, requireTLS: true, connectionTimeout: 10000,
    greetingTimeout: 10000, socketTimeout: 10000,
  });
  try {
    const heading = order_id ? "Biên nhận mua tác phẩm" : "Biên nhận nạp ví";
    const subject = heading + " PCK";
    const method = provider === "STRIPE_TEST" ? "Stripe Sandbox" :
      order_id ? "Ví PCK demo" : "Nạp thử PCK";
    const formattedAmount = currency.format(amount);
    const details = [
      ...(order_id ? [["Tác phẩm", post_title || "Tác phẩm PCK"]] : []),
      ["Thời điểm", dateTime.format(issued) + " (giờ Việt Nam)"],
      ["Phương thức", method],
      ["Mã biên nhận", id],
      order_id ? ["Mã đơn", order_id] : ["Mã giao dịch ví", wallet_entry_id],
      ...(provider_reference ? [["Mã tham chiếu", provider_reference]] : []),
    ];
    const result = await transport.sendMail({
      from: smtp.from,
      to: recipient.email_normalized,
      messageId: `<pck-receipt-${id}@${smtp.options.host}>`,
      subject,
      text: [
        subject, "", `Số tiền: ${formattedAmount}`,
        ...details.map(([label, value]) => `${label}: ${value}`),
        "", lookup, sandboxNotice,
      ].join("\n"),
      html: receiptHtml(subject, heading, formattedAmount, details),
    });
    if (!result.accepted?.length) throw new Error("SMTP chưa nhận thư.");
    return { sent: true, email: recipient.email_normalized };
  } finally {
    transport.close();
  }
}
