# Báo cáo tổng quan cập nhật — CodeForge (Group G2)

## 1. Cấu hình cần chỉnh trước khi test

* **Chạy SQL Server (SSMS) khác tên instance**: mặc định `application.properties` đang trỏ `localhost\VUATRUYVAN`. Nếu máy dùng instance khác (ví dụ `localhost` hoặc `localhost\SQLEXPRESS`), tạo hoặc cập nhật file **`backend/src/main/resources/application-secrets.properties`** (đã được `.gitignore` chặn) hoặc đặt biến môi trường `DB_URL`:

  ```properties
  spring.datasource.url=jdbc:sqlserver://<INSTANCE>;databaseName=CodeForgeDb;encrypt=false;trustServerCertificate=true
  ```

  *(Bỏ qua nếu máy cùng instance hoặc chạy profile H2 `dev`.)*

* **Rebuild database mới trên SSMS**: chạy lại `backend/src/main/resources/CodeForgeDB.sql` để đồng bộ đầy đủ bảng/cột Community Q&A mới và 2 tài khoản demo Learner (`khanhhung@codeforge.io` / `minhtien@codeforge.io`, mật khẩu `Learner@123`).

## 2. Tính năng mới: Real-Time RBAC Moderation không cần reload (G2)

Đáp ứng yêu cầu kiểm chứng phân quyền RBAC trên 2 trình duyệt khác nhau: **Learner đăng bài/câu hỏi mới và Admin thấy ngay trong hàng chờ duyệt mà không cần reload trang**.

### Backend (Spring Boot — Server-Sent Events + RBAC)

* **Dịch vụ đẩy sự kiện real-time (`ModerationEventService`)**:
  * Quản lý 2 kênh SSE độc lập bằng `CopyOnWriteArrayList<SseEmitter>` kèm heartbeat định kỳ 25 giây và tự động dọn kết nối ngắt:
    * `GET /api/admin/moderation/stream` (`AdminController`): kênh riêng cho Admin Console.
    * `GET /api/discussions/stream` (`DiscussionController`): kênh công khai cập nhật feed Community.

* **Bảo vệ phân quyền RBAC (`JwtAuthenticationFilter` & `SecurityConfig`)**:
  * Hỗ trợ fallback đọc `?token=<jwt>` **chỉ áp dụng riêng cho các endpoint kết thúc bằng `/stream`** (do `EventSource` của trình duyệt không gửi được custom header `Authorization`), đồng thời cấu hình `shouldNotFilterAsyncDispatch() = false` tương thích Spring Security 6.
  * Giữ nguyên rule `.hasRole("ADMIN")` trên `/api/admin/**`: tài khoản Learner gọi vào `/api/admin/moderation/stream` sẽ bị chặn `403 Forbidden`.

* **Điểm kích hoạt sự kiện (`DiscussionService`, `ExerciseService`, `AdminService`)**:
  * Tự động phát `"moderation-update"` tới Admin khi Learner đăng bài thảo luận (`PENDING`), tạo bài tập tùy chỉnh (`PENDING`), gửi báo cáo vi phạm (`REPORT_SUBMITTED`), hoặc khi Admin thực hiện duyệt/từ chối/xóa.
  * Tự động phát `"community-update"` tới Community feed khi Admin bấm **Approve / Reject / Delete** bài viết.

### Frontend (Vanilla JS)

* **Màn hình Admin (`frontend/js/admin.js`)**:
  * Tự động mở kết nối `EventSource` tới `/api/admin/moderation/stream` khi tài khoản có quyền Admin mở Admin Console.
  * Hiển thị trạng thái **Live** trên thanh Moderation Queue; khi có bài mới từ Learner, hệ thống tự động tải lại danh sách hàng chờ, cập nhật số liệu thống kê và hiển thị thông báo nổi **không cần F5/reload**.
  * Tích hợp cơ chế tự kết nối lại sau 3 giây và fallback polling 5 giây (chỉ chạy khi mất kết nối SSE).

* **Màn hình Learner (`frontend/js/community.js`)**:
  * Kết nối `/api/discussions/stream` để khi Admin duyệt bài ở trình duyệt khác, danh sách bài viết phía Learner cũng cập nhật trạng thái ngay lập tức mà không cần reload.

## 3. Các lỗi & vấn đề kỹ thuật đã khắc phục

* **Sửa lỗi encoding (mojibake) trong `CodeForgeDB.sql`**: Làm sạch toàn bộ ký tự lỗi UTF-8 (`â€”`, `â†’`, `Î±`) để script chạy ổn định trên SSMS.

* **Đồng bộ DDL `CodeForgeDB.sql` với JPA Entities**:
  * Bổ sung `code_language`, `code_snippet` vào bảng `dbo.discussions` và `dbo.discussion_replies`.
  * Bổ sung `upvotes`, `is_accepted` vào bảng `dbo.discussion_replies`.
  * Tạo mới bảng `dbo.discussion_reply_upvotes` cùng ràng buộc khóa ngoại và câu lệnh `DROP TABLE IF EXISTS` đúng thứ tự ở đầu script.

* **Tham số hóa `DB_URL` trong `application.properties`**: Giữ nguyên mặc định `localhost\VUATRUYVAN` và các cấu hình mail cũ, chỉ cho phép override `DB_URL` qua `application-secrets.properties` hoặc biến môi trường khi cần.

## 4. Kịch bản kiểm thử nhanh trên 2 trình duyệt

1. **Trình duyệt 1 (ví dụ Chrome)**: Đăng nhập **Admin** (`alex@codeforge.io` / `password123`) → mở **Admin Console → Moderation Queue** (kiểm tra chỉ báo **Live** đang bật).
2. **Trình duyệt 2 (ví dụ Edge hoặc Chrome Incognito)**: Đăng nhập **Learner** (`khanhhung@codeforge.io` / `Learner@123`) → vào **Community → New Discussion** và đăng 1 câu hỏi mới.
3. **Kết quả mong đợi**:
   * Bên **Trình duyệt 1 (Admin)**: bài viết mới tự động xuất hiện ngay trong Moderation Queue mà **không cần reload trang**.
   * Bấm **Approve** ở Trình duyệt 1 → bên **Trình duyệt 2 (Learner)**: bài viết chuyển sang trạng thái đã duyệt và hiển thị công khai ngay lập tức mà **không cần reload**.

## 5. Kết quả kiểm tra chất lượng code

* **Phạm vi thay đổi**: Gọn đúng các file liên quan đến Real-Time RBAC Moderation và đồng bộ SQL; không chỉnh sửa lan sang giao diện Light/Dark Mode, `#nav-admin`, IDE, Compiler, Notes hay User Tracking.
* **Kiểm tra cú pháp & dữ liệu**: Toàn bộ 13 file JS pass `node --check` (0 lỗi cú pháp); `CodeForgeDB.sql` sạch 100% lỗi encoding.