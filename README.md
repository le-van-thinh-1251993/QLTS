# QLTS — Quản lý Tài sản CNTT

Ứng dụng web quản lý tài sản CNTT nội bộ. Các tính năng chính:

- **Kho tài sản:** thêm/sửa, cấp phát, thu hồi, điều chuyển, in tem QR/barcode, import/export Excel, khấu hao.
- **Windows Agent:** tự thu thập cấu hình máy tính (CPU, RAM, ổ đĩa, pin, phần mềm…) và đưa vào kho tài sản.
- **Quản lý:** license phần mềm, nhân sự và người dùng, sơ đồ vị trí.
- **Vận hành:** cấp phát, kho vật tư và linh kiện, lịch bảo trì, đợt kiểm kê, hợp đồng và SLA.
- **Hạ tầng mạng:** theo dõi Wi-Fi, NAT, remote, kiểm tra ping/port.
- **Báo cáo** tập trung, **cài đặt**, sao lưu và khôi phục.

> **Lưu trữ dữ liệu:** dữ liệu nghiệp vụ (tài sản, nhân sự, license…) lưu trong **localStorage của trình duyệt**, mỗi trình duyệt một bản riêng. Riêng dữ liệu **Windows Agent** (thiết bị, token) lưu trên **máy chủ** trong `data/agent-store.json`. Nên quản lý tài sản trên một máy cố định và sao lưu định kỳ trong **Cài đặt**.
>
> **Làm lại từ đầu:** vào **Cài đặt → Sao lưu & Khôi phục → Vùng nguy hiểm → Xóa toàn bộ dữ liệu**. Hệ thống tự tải file backup về trước khi xóa, và giữ lại tài khoản quản trị, danh mục loại tài sản, phòng ban. Sau khi xóa, app không tự nạp lại dữ liệu mẫu. Thao tác này chỉ áp dụng cho trình duyệt hiện tại; `http://localhost:9000` và `http://192.168.0.15:9000` được tính là 2 nơi lưu riêng. Muốn xóa dữ liệu Agent trên server: dừng server, xóa `data/agent-store.json`, rồi chạy lại.

---

## Mục lục
1. [Yêu cầu](#yêu-cầu)
2. [Chạy ứng dụng](#chạy-ứng-dụng)
3. [Cấu trúc thư mục](#cấu-trúc-thư-mục)
4. [Windows Agent](#windows-agent)
5. [API Windows Agent](#api-windows-agent)
6. [Triển khai trên Vercel](#triển-khai-trên-vercel)
7. [Lưu ý bảo mật](#lưu-ý-bảo-mật)

---

## Yêu cầu

- **Node.js 14+**: không có dependency nào cần cài, không cần `npm install`.
- Trình duyệt hiện đại (Chrome, Edge, Firefox).
- **Windows Agent** chạy trên Windows 10/11/Server có sẵn Windows PowerShell 5.1. Không cần cài .NET hay Node trên máy được thu thập.

## Chạy ứng dụng

| Lệnh | Mô tả |
|---|---|
| `npm start` | Chạy server tại `http://localhost:9000`, **chỉ nhận kết nối từ chính máy này**. |
| `npm run start:lan` | Mở server cho **toàn mạng LAN** (`HOST=0.0.0.0`). Bắt buộc khi Windows Agent ở máy khác gửi dữ liệu về. Trang quản trị Agent cũng mở được từ máy khác. |
| `npm run build` | Tạo `config.js` từ biến môi trường (dùng khi build trên Vercel). |
| `run-localhost.bat` | Server tĩnh bằng PowerShell (`serve.ps1`, cổng 3000). **Không có API Agent**, chỉ dùng để xem giao diện. |

Biến môi trường:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `9000` | Cổng server |
| `HOST` | `127.0.0.1` | Địa chỉ lắng nghe (`0.0.0.0` = mở LAN) |
| `AGENT_ADMIN_LAN` | *(tắt)* | `1` = cho phép quản trị Agent (token, thiết bị) từ máy khác trong LAN |
| `QLTS_DATA_DIR` | `./data` | Thư mục lưu dữ liệu Agent |

Ở chế độ LAN, máy chủ cần **mở cổng firewall**. Chạy lệnh sau trong PowerShell (Run as administrator) **trên máy chạy server**:

```powershell
New-NetFirewallRule -DisplayName "QLTS Agent 9000" -Direction Inbound -Protocol TCP -LocalPort 9000 -Action Allow -Profile Domain,Private
```

Nên đặt **IP tĩnh** cho máy chủ. Agent cài định kỳ lưu cố định địa chỉ máy chủ, nên đổi IP thì phải cài lại Agent.

## Cấu trúc thư mục

```
├── index.html, assets.html, agents.html, ...   Các trang của ứng dụng
├── css/style.css                               Stylesheet dùng chung
├── js/
│   ├── localDB.js                              Lớp lưu trữ localStorage (API giống Supabase)
│   ├── auth.js, seating.js, script.js
│   ├── vendor/                                 Thư viện xem PDF/Word/Zip
│   └── modules/
│       ├── sidebar.js, rbac.js, page-*.js      Menu, phân quyền, logic từng trang
│       ├── agent-core.js                       Agent: tóm tắt, so sánh cấu hình, cảnh báo (dùng chung browser + Node)
│       ├── agent-sync.js                       Agent: đồng bộ thiết bị → Kho tài sản
│       └── page-agents.js                      Agent: giao diện trang Windows Agent
├── agent/qlts-agent.ps1                        Windows Agent (PowerShell)
├── server/agent-api.js                         API /api/agent/*
├── serve.js                                    Web server Node (static + API mạng + API Agent)
├── data/                                       Dữ liệu Agent (tự tạo, KHÔNG commit)
└── build-config.js, vercel.json                Cấu hình build/deploy Vercel
```

---

## Windows Agent

Menu: **Quản lý tài sản → Windows Agent** (`agents.html`).

### Agent thu thập những gì

| Nhóm | Thông tin |
|---|---|
| Hệ thống | Tên máy, hãng, model, serial, UUID, loại máy (Laptop/Desktop/Server/VM), domain, người dùng đăng nhập |
| CPU | Tên, số nhân/luồng, xung, socket |
| RAM | Tổng dung lượng, **từng thanh** (khe, dung lượng, loại DDR, bus, hãng, part number), số khe trống/tối đa |
| Ổ đĩa | Model, loại (SSD/HDD/NVMe), dung lượng, **sức khỏe**, serial. Với quyền Admin có thêm nhiệt độ, % hao mòn SSD, số giờ chạy |
| Phân vùng | Ký tự ổ, nhãn, dung lượng đã dùng/còn trống |
| Mainboard & BIOS | Hãng, model, serial, phiên bản BIOS, ngày BIOS, UEFI/Legacy |
| Đồ họa & màn hình | GPU, VRAM, driver, độ phân giải; màn hình rời (hãng, model, kích thước, năm SX, serial) |
| Mạng | Card mạng, MAC, IP, gateway, DNS, DHCP, tốc độ, SSID Wi-Fi |
| Pin laptop | % pin hiện tại, **độ chai**, **sức khỏe** (dung lượng sạc đầy/thiết kế), **số chu kỳ sạc** |
| Windows | Phiên bản, build, ngày cài, uptime, **trạng thái kích hoạt** (5 ký tự cuối của key) |
| Bảo mật | Phần mềm diệt virus, bật/tắt, đã cập nhật chưa |
| Phần mềm | Danh sách phần mềm đã cài: tên, phiên bản, nhà phát hành, ngày cài, dung lượng |

### Triển khai

1. **Chạy server ở chế độ LAN** bằng `npm run start:lan`, rồi mở firewall cổng 9000 (xem trên).
2. **Tạo token:** vào tab **Enrollment Token**, nhập tên đợt triển khai, số máy tối đa (mặc định 1000) và số ngày hiệu lực.
3. **Tải bộ cài:** ở tab **Triển khai Agent**:
   - **URL máy chủ:** IP LAN của máy chạy QLTS, ví dụ `http://192.168.0.15:9000`.
   - **Token:** chọn ở ô bên cạnh (dạng `ENROLL-QLTS-…`). **Không** nhập tên đợt triển khai.
   - Chọn chế độ, rồi bấm **Tải file cài đặt (.bat)**.
4. **Gửi file `.bat`** cho người dùng, họ double-click để chạy.
5. **Xem kết quả:** thiết bị hiện ở tab **Thiết bị** và **tự động được thêm vào Kho tài sản**, trạng thái *Trong kho*, chưa gán người dùng.

| Chế độ | Quyền Admin | Hoạt động | Dùng khi |
|---|---|---|---|
| **Chạy 1 lần** (`QLTS-Agent-RunOnce.bat`) | Không cần | Thu thập và gửi ngay, không cài gì | Gửi cho người dùng để kiểm kê |
| **Cài đặt chạy định kỳ** (`QLTS-Agent-Setup.bat`) | Cần | Tạo Task Scheduler (tài khoản SYSTEM) chạy khi khởi động và mỗi N giờ. Thiếu quyền Admin thì tự chuyển sang chạy 1 lần | IT cài để theo dõi lâu dài |

Triển khai hàng loạt (GPO/RMM): nút **Sao chép lệnh triển khai** tạo lệnh PowerShell tải script trực tiếp từ máy chủ. Có thể chạy script trực tiếp:

```powershell
powershell -ExecutionPolicy Bypass -File qlts-agent.ps1 -Server http://192.168.0.15:9000 -Token ENROLL-QLTS-XXXX [-Install -IntervalHours 4] [-Insecure]
powershell -ExecutionPolicy Bypass -File qlts-agent.ps1 -OutFile C:\temp\may.json   # chỉ lưu file, không gửi
powershell -ExecutionPolicy Bypass -File qlts-agent.ps1 -Uninstall                  # gỡ lịch chạy (Admin)
```

### Đồng bộ vào Kho tài sản

- **Thiết bị mới:** tạo tài sản với mã tự sinh theo loại (Laptop/PC). Cột **Cấu hình** ghi theo định dạng `- Chip: … - Ram: … - Ổ cứng: …`. Người dùng để trống.
- **Thiết bị đã có trong kho:** nếu khớp **serial** thì tự liên kết với tài sản đó, không tạo trùng. Có thể **liên kết thủ công** trong chi tiết thiết bị.
- **Tài sản đã liên kết:** cột Cấu hình được cập nhật theo lần gửi mới nhất (tắt được bằng *Tự cập nhật cấu hình*). Người dùng, vị trí, trạng thái **không bị thay đổi**.
- **Xóa tài sản** do Agent tạo: Agent không tự tạo lại. Muốn thêm lại thì bấm **Thêm** thủ công.
- Tài sản có Agent hiện nhãn **Agent** trong Kho tài sản, bấm vào để xem cấu hình chi tiết.
- Việc đồng bộ chạy khi mở trang **Windows Agent** hoặc **Kho tài sản** trên trình duyệt quản lý.

### Theo dõi & cảnh báo

- **Ô thống kê** (Thiết bị, Đang hoạt động, Đã vào tài sản, Thay đổi cấu hình, Cảnh báo sức khỏe): bấm vào để lọc danh sách.
- **Cấu hình chuẩn (Baseline):** lần gửi đầu được lấy làm chuẩn. Khi RAM, ổ đĩa, CPU, mainboard hoặc GPU thay đổi, hệ thống cảnh báo và ghi vào **lịch sử tài sản**. Bấm *Đặt làm cấu hình chuẩn* để chấp nhận thay đổi.
- **Cảnh báo sức khỏe:** ổ đĩa lỗi hoặc hao mòn ≥ 70%, nhiệt độ ≥ 70°C, phân vùng trống < 10%, pin chai (sức khỏe < 70%), antivirus tắt hoặc thiếu, Windows chưa kích hoạt.
- **Đang hoạt động** = gửi dữ liệu trong khoảng 2 × chu kỳ + 1 giờ. Máy *Chạy 1 lần* sẽ chuyển sang *Quá hạn gửi* sau vài giờ, điều này là bình thường.

### Enrollment Token

- Token chỉ dùng để **đăng ký máy mới**. Sau khi đăng ký, mỗi máy nhận **khóa riêng**.
- **Hết hạn / thu hồi** token chỉ chặn máy mới. Máy đã đăng ký vẫn gửi dữ liệu bình thường.
- **Sửa giới hạn:** đổi tên, số máy tối đa, ngày hết hạn hoặc chọn *Không hết hạn*.
- Một máy chạy nhiều lần (hoặc cả bản 1 lần lẫn bản định kỳ) chỉ tính **1 thiết bị** và **1 lượt** token. Thiết bị được nhận diện theo UUID phần cứng.

### Khi không kết nối được máy chủ

Agent lưu file `QLTS_<TÊNMÁY>_<thời gian>.json` ra Desktop. Lấy file đó rồi bấm **Nhập file JSON** trên trang Windows Agent. Cách này cũng dùng được với bản tĩnh trên Vercel. File cũ hơn dữ liệu hiện có sẽ được bỏ qua.

### Xử lý sự cố

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| `Token không hợp lệ` / *là tên đợt triển khai* | File `.bat` chứa sai token. Tải lại và **chọn token** dạng `ENROLL-QLTS-…`. |
| `Token đã hết hạn / hết lượt` | Vào **Enrollment Token → Sửa giới hạn**, hoặc tạo token mới. |
| `Unable to connect` / gửi thất bại | Server chưa chạy `npm run start:lan`, chưa mở firewall cổng 9000, hoặc sai IP. Kiểm tra bằng cách mở `http://<IP>:9000` từ máy đó. |
| Double-click không chạy | SmartScreen chặn: bấm *More info → Run anyway*. Nếu công ty chặn `.bat`/PowerShell bằng GPO thì cần nhờ IT. |
| Trang Agent báo *mở từ máy khác*, không thấy token | Server đang chạy `npm start`. Chạy lại bằng `npm run start:lan`. |
| Thiếu nhiệt độ / hao mòn SSD | Cần quyền Admin. Bản *Cài đặt định kỳ* chạy bằng SYSTEM nên có đủ. |

Log trên máy người dùng: `C:\Users\Public\QLTS-Agent-log.txt` (bộ cài `.bat`) và `C:\ProgramData\QLTSAgent\agent.log` (bản cài định kỳ). Log từ chối đăng ký hiển thị trên console của server.

---

## API Windows Agent

Mọi endpoint trả về JSON `{ ok, ... }`.

| Phương thức | Đường dẫn | Mô tả |
|---|---|---|
| `POST` | `/api/agent/report` | Agent gửi báo cáo. Header `X-Enroll-Token` (lần đầu) hoặc `X-Agent-Key` |
| `GET` | `/api/agent/info` | Trạng thái server, IP LAN, chế độ LAN |
| `GET` / `POST` | `/api/agent/tokens` | Danh sách / tạo token `{ name, max_uses, days }` |
| `POST` | `/api/agent/tokens/:id/update` | Sửa `{ name, max_uses, expires_at \| null }` |
| `POST` | `/api/agent/tokens/:id/revoke` | Thu hồi token |
| `DELETE` | `/api/agent/tokens/:id` | Xóa token |
| `GET` | `/api/agent/devices` | Danh sách thiết bị (không kèm danh sách phần mềm) |
| `GET` / `DELETE` | `/api/agent/devices/:id` | Chi tiết đầy đủ / xóa thiết bị |
| `POST` | `/api/agent/devices/:id/baseline` | Đặt cấu hình hiện tại làm chuẩn |
| `POST` | `/api/agent/import` | Nhập báo cáo JSON `{ reports: [...] }` |

Mọi endpoint **trừ `/report`** là API quản trị. Mặc định chỉ gọi được từ chính máy chủ; muốn mở cho LAN thì đặt `AGENT_ADMIN_LAN=1`. `npm run start:lan` đã đặt sẵn biến này.

---

## Triển khai trên Vercel

Project có sẵn `vercel.json` và `VERCEL_SETUP.md`:
1. Push source code lên GitHub.
2. Import repository vào Vercel, thêm biến môi trường theo `VERCEL_SETUP.md`.
3. Deploy theo cấu hình mặc định.

Vercel chỉ phục vụ file tĩnh, **không có API Windows Agent**. Trang Windows Agent sẽ chạy ở *chế độ Offline*: vẫn tải được Agent (để trống URL máy chủ) và **Nhập file JSON**. Để Agent gửi dữ liệu tự động, chạy `serve.js` trên một máy trong mạng nội bộ.

## Lưu ý bảo mật

- **Không commit** `config.js` (key Supabase) và thư mục `data/` (token, khóa Agent). Cả hai đã có trong `.gitignore`. Server cũng chặn truy cập tĩnh vào `data/`, `server/` và file ẩn.
- Dữ liệu Agent gửi lên được coi là không tin cậy: hiển thị luôn được escape, và ký tự HTML bị loại bỏ trước khi ghi vào tài sản.
- `npm run start:lan` cho **mọi máy trong LAN** xem và tạo token, nên chỉ dùng trong mạng tin cậy. Nếu chỉ quản trị trên máy chủ, chạy `HOST=0.0.0.0` mà không đặt `AGENT_ADMIN_LAN`.
- **Sao lưu `data/agent-store.json`** cùng với bản sao lưu dữ liệu ứng dụng trong **Cài đặt**.
