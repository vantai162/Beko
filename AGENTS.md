# AGENTS.md

Quy tắc cho agent (Claude, Codex, Copilot...) và người làm việc trong repo này. Đọc hết trước khi sửa code.

## Đọc trước khi làm bất cứ việc gì

1. [`CONTEXT.md`](CONTEXT.md): glossary. Dùng đúng thuật ngữ ở đó trong code, issue, PR, tài liệu; cần thuật ngữ mới
   thì sửa glossary trong cùng PR.
2. [`docs/README.md`](docs/README.md) rồi [`docs/product/overview.md`](docs/product/overview.md): Beko là gì, quyết
   định nền tảng, nguyên tắc thường trực.
3. Tài liệu nghiệp vụ của phần đang làm trong [`docs/product/`](docs/product/). Phần **Quyết định nghiệp vụ** là ràng
   buộc; phần **Gợi ý cho team** đổi được nếu có lý do.
4. Issue đang làm trên GitHub: acceptance criteria và mục "Khi có câu hỏi".

## Dự án

Beko là watch party tự host cho nhóm 4–5 người. Bài toán lõi là **Synchronized Playout**: mọi Viewer thấy cùng một
frame cùng lúc. Đây là đồ án nặng nghiên cứu: phần lõi (sync) làm kỹ, mọi con số có nguồn hoặc đo được bằng code.

- Media server tự viết bằng **Go + Pion** (không dùng LiveKit làm thành phần; LiveKit, Neko chỉ là tài liệu tham khảo).
- Coordinator **C# / ASP.NET Core**: Room, quyền, playhead, Sync Policy, signaling.
- Web client **React + Vite + TypeScript**, chỉ Chrome/Edge desktop.
- Chỉ self-host bằng `docker compose`; không tài khoản; admin password qua env.

Ngoài phạm vi, không thêm: voice/text chat, livestream thường, Safari/Firefox/mobile, multi-tenant SaaS (chỉ tài liệu
định hướng). Xem [`docs/product/overview.md`](docs/product/overview.md).

## Khi có câu hỏi

Tự quyết trước, chỉ hỏi domain expert khi thật cần. Quy tắc đầy đủ ở
[`docs/process/backlog.md`](docs/process/backlog.md), tóm tắt:

- Câu hỏi kỹ thuật, UI, câu chữ, con số ngưỡng, công cụ, thư viện: tự quyết, ghi lý do trong PR hoặc tài liệu.
- Câu hỏi nghiệp vụ: tra `docs/product/` và áp nguyên tắc thường trực trong `overview.md`; ghi "giả định theo nguyên
  tắc ...".
- Chỉ hỏi khi câu trả lời đổi điều sản phẩm hứa, ai được làm gì, hoặc điều không bao giờ được xảy ra. Gom câu hỏi
  trong issue, kèm mặc định, và làm tiếp theo mặc định.
- **Không chờ domain expert duyệt.** Làm xong hẳn rồi tự merge, không cần ai review. PR cực kỳ quan trọng (ADR,
  contract giữa các service, đổi điều sản phẩm hứa) thì thêm LyyHua làm reviewer; có góp ý thì xử lý xong rồi tự
  merge, không chờ approve. PR có mục "Tóm tắt cho domain expert" (template PR); domain expert đối chiếu tóm tắt với
  code thật sau, feedback thành issue mới. Không có buổi demo.

## Ghi lại blocker

Áp cho mọi agent và mọi phần của repo. Gặp blocker nào cũng ghi vào [`docs/blockers.md`](docs/blockers.md), để lúc báo cáo
có sẵn nội dung thuyết trình.

- Blocker là điều làm dừng hoặc chậm việc đang làm và phải tìm nguyên nhân hoặc đổi cách làm: bug khó, giới hạn của
  trình duyệt hay thư viện, phép đo sai, môi trường, quy trình. Lỗi gõ hay lỗi sửa được ngay thì không ghi.
- Ghi ngay trong nhánh đang làm, cùng PR; không để dồn tới cuối.
- Mỗi mục có đủ: thấy gì, vì sao, cách giải quyết; có số đo trước và sau thì ghi kèm. Viết để người không làm phần đó
  cũng hiểu.
- Chưa giải quyết được thì ghi vào "Còn mở"; giải quyết xong thì chuyển sang đúng nhóm. Nguyên nhân mới là suy đoán
  thì ghi rõ là suy đoán.

## Bố cục

```
server/   Coordinator ASP.NET Core (.NET 10): Beko.Server/, Beko.Server.Tests/ (xem "Coordinator")
media/    Media server Go (xem "Media server"; Pion thêm khi làm WebRTC)
web/      React + Vite + TS
scripts/  script dev (dev-smoke.sh, test-media.sh, lab.sh: lab nhiều Viewer)
docs/     product/ (quyết định nghiệp vụ), research/, process/, adr/, report-latex/ (báo cáo đồ án); scenarios.md, lab.md, blockers.md
.github/  CI (web-ci, server-ci, media-ci), template issue (epic, user story, issue nghiên cứu)
compose.yaml  docker compose để self-host (bản production, profile https); compose.dev.yaml thay web bằng Vite cho dev
Makefile  lệnh dev chạy thẳng trên máy (make help)
CONTEXT.md  glossary
```

Ranh giới giữa các service: [ADR 0001](docs/adr/0001-coordinator-owns-room-state.md). Coordinator giữ mọi state của
Room và playhead; trình duyệt chỉ nói với coordinator qua SignalR; coordinator gọi media server qua HTTP nội bộ `/v1`.
Contract phác thảo ở [`docs/research/service-boundary.md`](docs/research/service-boundary.md). State cần sống qua
restart nằm trong một file SQLite do coordinator giữ: [ADR 0002](docs/adr/0002-sqlite-for-coordinator-state.md). Remux và Transcode đi
qua coordinator, media server tạo đoạn theo playhead: [ADR 0003](docs/adr/0003-client-playback-segments-through-coordinator.md). Contract khai báo
ở `server/Beko.Server/Contracts/`, `media/internal/api/contract.go`, `web/src/lib/contracts.ts`.

## Git

- **Không commit, push hay mở PR khi chưa được người dùng cho phép.** Mỗi lần cho phép chỉ áp cho lần đó.
- Không commit trên `main`. Đặt nhánh `feat/<slug>`, `fix/<slug>`, `chore/<slug>` hoặc `docs/<slug>`.
- Commit message:

  ```
  <loại>(<vùng>): <mô tả ngắn>

  - chi tiết nếu cần
  ```

  - `<loại>`: `feat`, `fix`, `chore`, `docs`.
  - `<vùng>`: `server`, `media`, `web`, `deploy`, `docs`, `root`.
  - Chữ thường, mệnh lệnh, không dấu chấm cuối. Ví dụ: `feat(web): add viewer page`.
  - Body nói *vì sao* khi diff không tự nói được.
  - Không thêm dòng `Co-Authored-By` vào commit message.
- Mô tả PR tự đứng được: tóm tắt phạm vi, nói rõ cái gì ngoài phạm vi, không trích file bị gitignore. PR đóng issue
  nào thì ghi `Closes #N`.

## Secret và cấu hình

- Không đưa secret (admin password, token, key) vào code, commit message hay diff.
- File thật (`.env`, `appsettings.Development.json` có secret) bị gitignore; commit file `.example` tương ứng. Giá trị
  thật lấy từ biến môi trường.

## Code

- **Không comment thừa.** Chỉ comment khi cần: một dòng ngắn giải thích *vì sao*, không phải *cái gì*.
- Giữ nhỏ và đơn giản. Không thêm abstraction, thư viện hay service khi chưa có nhu cầu thật.
- Đặt tên: TypeScript `camelCase`; C# theo chuẩn .NET (`PascalCase` cho type và member); Go theo chuẩn Go. JSON qua
  SignalR và REST là `camelCase` (mặc định của ASP.NET Core); không đổi tên ở một phía.
- Contract message giữa các service (tên method, payload) khai báo ở một chỗ mỗi phía; đổi cả hai phía trong cùng một
  thay đổi.

## Thời gian và đồng bộ

Đây là lõi của dự án; sai ở đây là hỏng mục đích của Beko.

- Mọi timestamp gửi qua mạng là **UTC epoch milliseconds** (số), không bao giờ là chuỗi giờ địa phương.
- Đồng hồ là đầu vào: logic sync và đo đạc nhận một hàm `now()` (đã cộng offset so với server) thay vì gọi thẳng
  `Date.now()` / `performance.now()` / `DateTime.UtcNow`, để test cố định được thời gian.
- Mọi ngưỡng (dead zone, bước chỉnh, ngưỡng nhảy, delay mục tiêu, ngưỡng của Sync Policy) là **named constant** ở một
  chỗ, có comment dẫn nguồn (issue nghiên cứu hoặc số đo). Con số là lựa chọn UX thì ghi rõ "lựa chọn UX".
- Skew được đo bằng code và ghi lại; không chấp nhận "nhìn thấy khớp".

## Coordinator (server/)

### Bố cục

```
server/Beko.Server/
├── Hubs/          SignalR hub (/hubs/room): đầu vào chính của trình duyệt
├── Controllers/   HTTP API (/api/...): health, tạo Room, file
├── Services/      state "nóng" trong RAM (Room, playhead, Viewer online) và điều phối; singleton
├── Domain/        logic thuần: playhead, Sync Policy, ngưỡng; nhận now(), không DI, không I/O
├── Repositories/  đọc/ghi SQLite qua EF Core, mỗi loại dữ liệu một repo
├── Clients/       gọi service khác (MediaServerClient → media server)
└── Contracts/     payload qua SignalR, HTTP và API nội bộ
```

Migration của EF Core nằm trong `Repositories/Migrations/`, sinh bằng
`dotnet ef migrations add <Tên> --project Beko.Server --output-dir Repositories/Migrations`; không sửa tay.

### Luồng

```
Hub / Controller → Service → Domain
                      ├──→ Repository → SQLite
                      └──→ Client → media server
```

- **Hub và Controller** chỉ nhận yêu cầu, kiểm tham số, gọi Service, trả kết quả. Không logic, không truy cập DB.
- **Service giữ state trong RAM** và không đọc DB mỗi yêu cầu. Repository chỉ được gọi khi lưu hoặc khôi phục theo
  [ADR 0002](docs/adr/0002-sqlite-for-coordinator-state.md) (khi có lệnh, theo chu kỳ, khi SIGTERM, khi khởi động).
  Không gọi I/O trên đường xử lý một lệnh phát nếu không bắt buộc.
- **Domain** là chỗ của luật (giống `web/src/lib/`); unit test gọi thẳng, không cần host hay DB.
- **Repository cụ thể theo việc** (`SaveCheckpointAsync`, `LoadActiveRoomsAsync`). Không generic repository
  (`IRepository<T>`): `DbContext` đã là repository.
- Không đặt state trong thuộc tính của Hub hay Controller: mỗi lần gọi là một instance mới.
- Chỉ tạo interface khi có hơn một implementation hoặc test cần thay thế mà không dùng được thứ có sẵn
  (`TimeProvider`/`FakeTimeProvider`, `WebApplicationFactory`).

## Media server (media/)

### Bố cục

```
media/
├── main.go          nối mọi thứ, đọc env; không logic
└── internal/
    ├── api/         HTTP /v1 nhận lệnh từ coordinator, contract (contract.go)        ≈ Controller
    ├── analysis/    Media Analysis: ffprobe/ffmpeg, fps thật và cảnh báo chi phí     ≈ Domain
    ├── stream/      EncodeRun và đoạn fMP4 theo Room, chạy theo playhead (ADR 0003)   ≈ Service
    ├── playout/     logic thuần: timestamp RTP từ mốc + PTS, ánh xạ NTP↔RTP cho SR    ≈ Domain
    ├── rtc/         Pion: PeerConnection, interceptor, Sender Report tự viết
    └── encode/      lệnh và tiến trình ffmpeg: track cho EncodeRun, bản tạo trước
```

`playout/`, `rtc/` đang chỉ có `doc.go` giữ chỗ; xoá phần comment placeholder khi thêm file thật
đầu tiên, giữ dòng mô tả package.

### Luồng

```
api → stream → playout
         ├──→ rtc → trình duyệt (RTP/RTCP)
         └──→ encode → ffmpeg/GStreamer
```

- Đặt tên package theo việc nó làm, không theo tầng (`controllers`, `services`, `utils`)
  ([Go blog: Package names](https://go.dev/blog/package-names)); code nằm trong `internal/`
  ([module layout](https://go.dev/doc/modules/layout#server-project)).
- **Không có repository**: media server không lưu gì
  ([ADR 0001](docs/adr/0001-coordinator-owns-room-state.md)); mọi state dựng lại được từ `PUT` của coordinator.
- **`api` chỉ giải mã yêu cầu và gọi `stream`**; không logic.
- **`playout` là hàm thuần nhận `now()`** và có unit test; Sender Report dùng đồng hồ hệ thống và PTS của media
  ([sfu-anatomy](docs/research/sfu-anatomy.md), phương án C).
- Package dưới không import package trên: `playout` không import `stream` hay `api`.

## Frontend (web/)

### Bố cục

```
web/src/
├── modules/<feature>/     mỗi tính năng một thư mục (room, player, settings...)
│   ├── components/        mỗi component một file
│   ├── <feature>.hooks.ts mọi custom hook của tính năng
│   └── <feature>.types.ts type và contract của tính năng
├── lib/                   logic TS thuần, không React: clock sync, ngưỡng sync, đo Skew
├── shared/                component và hook dùng chung
└── app/                   entry point, route, provider
```

### Component

- **Mỗi component một file.** Tên file là tên component dạng `PascalCase` (`ViewerPlayer.tsx`).
- Chỉ named export, không `export default`.
- Props khai báo bằng `type <Name>Props`. Không `any`.
- Component chỉ render và nối event. Logic dài hơn vài dòng vào hook hoặc `lib/`.

### Hook

- **Mọi custom hook của một tính năng nằm trong một file** `<feature>.hooks.ts`. Không khai báo custom hook trong file
  component. Chỉ tách khi file khó đọc, và khi đó tách vào `hooks/` trong tính năng.
- Hook nối React với `lib/`; luật (tính offset, quyết định theo ngưỡng) nằm trong `lib/` dạng hàm thuần để unit test
  không cần React.
- Giữ `react/rules-of-hooks` và `react/exhaustive-deps` là error (`.oxlintrc.json`). Không tắt bằng comment để che
  dependency thiếu.

### State và hiệu năng

- Bắt đầu bằng `useState` cục bộ. State của cả Room nằm trong một context mỗi tính năng; không thêm thư viện state.
- Giá trị đổi mỗi frame hoặc vài ms (delay đo được, jitter buffer target, timestamp frame) để trong `useRef`, không
  để trong state. Đẩy lên UI với tần suất thấp (vài lần mỗi giây).

### UI library và design token

- UI dùng Ant Design 6. Dựng layout bằng component của nó (`Layout`, `Flex`, `Space`, `Card`, `Typography`...) trước
  khi viết CSS riêng. Không Tailwind, không thư viện CSS-in-JS nào khác ngoài cái antd có sẵn.
- Mọi màu, font, radius lấy từ `src/shared/theme/tokens.ts`:
  - `antdTheme` truyền vào `ConfigProvider` một lần trong `AppProviders`; component antd tự nhận.
  - Trong component, đọc giá trị theme bằng `theme.useToken()` (`token.colorPrimary`, `token.colorTextSecondary`).
  - Giá trị antd không có token (`syncColors`, `tabularNums`) export từ `tokens.ts` và import thẳng.
- Không viết hex hay `rgb()` trong component; thêm vào `tokens.ts`.
- `style` chỉ chứa giá trị layout (width, margin, gap) và giá trị runtime (độ rộng thanh theo delay đo được), không
  chứa màu.
- Dùng `tabularNums` cho số cập nhật liên tục (delay, offset) để không nhảy chữ.
- Dùng `App.useApp()` cho `message`, `notification`, `modal`, không dùng hàm tĩnh `message.success(...)`, để theo theme.

### Format và lint

- Prettier `printWidth` 120, 2 dấu cách, nháy kép, có dấu chấm phẩy.
- Lint bằng oxlint (`.oxlintrc.json`): không `any`, `type` thay `interface`, không default export, không `console.log`.
- Import từ `src` bằng alias `~/` (`~/shared/theme/tokens`).

## Test

- Logic thuần (ước lượng clock offset, chọn delay mục tiêu, điều chỉnh theo ngưỡng, Sync Policy) phải có unit test.
- Mỗi hành vi có đúng một test chịu trách nhiệm; không viết test chỉ kiểm "A gọi B".
- Sửa bug kèm test đã fail trước khi sửa.
- Acceptance criteria của issue được kiểm bằng test tự động hoặc số đo của lab, không bằng "domain expert thấy ổn".

## Script

- Bash, idempotent, mặc định không phá huỷ. Nhận tham số thay vì hard-code đường dẫn.

## Lệnh

Cập nhật mục này khi mỗi phần được dựng. `Makefile` ở gốc gói các lệnh dưới đây: `make` để xem danh sách, `make dev`
chạy cả ba service trên máy, `make ci` chạy đúng các bước CI. Đổi lệnh ở đây thì đổi cả `Makefile`.

```bash
cd web && npm install            # Node 22+
cd web && npm run dev            # Vite ở :5173, proxy /api và /hubs tới coordinator (BEKO_SERVER_URL, mặc định :5080)
cd web && npm run ci             # format:check + lint + type-check + test; chạy trước khi xin commit
cd web && npm run build          # build production vào web/dist
cd web && npm run test:e2e       # E2E Away trên Chrome/Edge thật (sau npm run build)
cd web && npm run test:e2e:persistence  # E2E persistence qua restart container (thêm --local chạy cục bộ)

cd server && dotnet test Beko.slnx                              # .NET 10 SDK
cd server && dotnet format Beko.slnx --verify-no-changes        # format; build bật TreatWarningsAsErrors
cd server && dotnet run --project Beko.Server                   # coordinator ở :5080, media ở BEKO_MEDIA_URL (mặc định :8080)

cd media && go test ./... && go vet ./... && gofmt -l .         # Go 1.27
cd media && go run .                                            # media server ở BEKO_MEDIA_ADDR (mặc định :8080)

# Coordinator từ chối khởi động khi thiếu BEKO_ADMIN_PASSWORD: đặt trong .env (docker compose) hoặc export (chạy thẳng)
docker compose up --build -d     # bản production, cả ba service; mở http://localhost:5173. HTTPS: xem README
docker compose -f compose.yaml -f compose.dev.yaml up --build -d  # dev: Vite ở :5173, coordinator ở :5080
scripts/dev-smoke.sh             # kiểm web → coordinator → media server, SignalR qua proxy; đo độ trễ C# → Go
scripts/skew-report.sh <timeline.ndjson> [500,1000]   # phân tích timeline Skew tải ở trang chủ (admin)
scripts/test-media.sh            # bộ file test dùng chung (cần ffmpeg); --verify kiểm đáp án; xem testdata/media/README.md
scripts/lab.sh run               # lab 5 Viewer Chrome headless × cách phát × kịch bản × Sync Policy, tự dựng service; xem docs/lab.md
scripts/lab.sh compare [cũ/summary.json] <mới/summary.json>   # so hai lần chạy lab; bỏ trống "cũ" là so với baseline
docker compose down              # thêm -v để xoá volume (mất beko.db)
```

CI: `web-ci.yml` chạy cùng các bước như `npm run ci`, rồi `npm run build`; `server-ci.yml` chạy restore, format, build,
test; `media-ci.yml` chạy gofmt, vet, test, build. `scripts/dev-smoke.sh` chạy tay sau `docker compose up`;
`scripts/lab.sh` chạy tay (cần Chrome, khoảng 1 giờ cho đủ tổ hợp), không chạy trong CI. Thêm bước vào
một bên thì thêm vào bên kia trong cùng thay đổi.

## Giữ quy tắc sống

Khi code và quy tắc mâu thuẫn, sửa một trong hai trong cùng thay đổi. Quy tắc không ai theo còn tệ hơn không có.
Cập nhật file này khi bố cục thư mục hoặc lệnh thay đổi.
