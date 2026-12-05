# Trạng thái nâng cấp PCK

## Đã xong

- **Mua bán và phí sàn.** Người mua thanh toán qua ví PCK. Commerce ghi đơn, quyền tải, phí sàn 20% và phần tiền bán theo từng đơn trên Neon. Thuế demo 10% được tính trong phần phí sàn.
- **Đối soát và chi trả demo.** Tiền bán đủ điều kiện tự chuyển sang chờ chi trả khi đến kỳ. Admin có thể duyệt đối soát sớm. Người bán gửi yêu cầu chi trả và admin duyệt hoặc từ chối. Yêu cầu đã duyệt có mã đối chiếu và chỉ được ghi chi một lần.
- **Hoàn tiền.** Hoàn toàn bộ về ví người mua, thu hồi quyền tải và hủy yêu cầu chi trả đang chờ. Đơn đã chi trả cần xử lý thu hồi khoản chi trước khi hoàn.
- **Biên nhận.** Khoản nạp và đơn mua thành công có biên nhận email. Người dùng tra cứu biên nhận của mình và admin tra cứu toàn bộ. Có trạng thái gửi và nút gửi lại khi gửi lỗi.
- **Kho Đã mua.** Người mua tải được tệp đã lưu kể cả khi tác giả rút bài khỏi kho công khai. Tác phẩm bị gỡ do vi phạm tuân theo trạng thái kiểm duyệt.
- **Preview Premium.** Dùng watermark `PCK PREVIEW` đóng vào tệp. Đã bỏ lớp tam giác mờ và thêm lớp trong suốt chặn chuột phải, kéo ảnh trong gallery. Ảnh hoặc video Premium có thể được chọn làm bìa.
- **Chống repost.** SHA-256 phát hiện file trùng nguyên bản. pHash phát hiện ảnh gần giống của tài khoản khác khi phát hành. Tệp bị phát hiện vẫn nằm trong bản nháp để tác giả xử lý.

## Chưa xong

- **Kiểm thử xuyên suốt trên web.** Cần chạy một giao dịch từ Stripe Sandbox qua mua, nhận biên nhận trong hộp thư thật, tải và chi trả demo. Các bước cốt lõi đã được kiểm thử riêng.
- **Thu tiền và chi trả thật.** Bản hiện tại dùng ví demo và Stripe Sandbox. Vận hành thật cần tích hợp thanh toán và chi trả live, xác minh người bán, xác định nghĩa vụ thuế và quy trình thu hồi khi hoàn tiền sau chi trả.
- **Giấy phép sử dụng.** Cần hiển thị điều khoản miễn phí và Premium, đồng thời lưu điều khoản áp dụng tại thời điểm mua.
- **Hạng mục mở rộng.** Tải ảnh theo tỷ lệ 16:9, 9:16, 1:1 và phát hiện video repost sau khi cắt hoặc nén lại.
