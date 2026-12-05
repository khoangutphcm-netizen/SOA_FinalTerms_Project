import nodemailer from "nodemailer";
import { smtpSettings } from "./identity-handlers.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Ho_Chi_Minh",
});
const currency = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });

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
    const subject = order_id ? "Biên nhận mua tác phẩm PCK" : "Biên nhận nạp ví PCK";
    const method = provider === "STRIPE_TEST" ? "Stripe Sandbox" :
      order_id ? "Ví PCK demo" : "Nạp thử PCK";
    const result = await transport.sendMail({
      from: smtp.from,
      to: recipient.email_normalized,
      messageId: `<pck-receipt-${id}@${smtp.options.host}>`,
      subject,
      text: [
        subject, "", `Mã biên nhận: ${id}`,
        `Thời điểm: ${dateTime.format(issued)} (giờ Việt Nam)`,
        `Số tiền: ${currency.format(amount)}`,
        `Phương thức: ${method}`,
        ...(order_id ? [`Mã đơn: ${order_id}`, `Tác phẩm: ${post_title || "Tác phẩm PCK"}`] :
          [`Mã giao dịch ví: ${wallet_entry_id}`]),
        ...(provider_reference ? [`Mã tham chiếu: ${provider_reference}`] : []),
        "", "Bạn có thể đối chiếu trong mục Tài khoản → Biên nhận trên PCK.",
        "Biên nhận giao dịch thử nghiệm.",
      ].join("\n"),
    });
    if (!result.accepted?.length) throw new Error("SMTP chưa nhận thư.");
    return { sent: true, email: recipient.email_normalized };
  } finally {
    transport.close();
  }
}
