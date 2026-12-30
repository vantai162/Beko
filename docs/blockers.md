# Blocker đã gặp và cách giải quyết

Những điều đã làm chậm hoặc chặn việc trong Beko, để dùng khi báo cáo và để người sau không vấp lại. Mỗi mục: thấy gì,
vì sao, đã làm gì. Khi nào phải ghi và ghi thế nào: mục "Ghi lại blocker" trong [`AGENTS.md`](../AGENTS.md).

Phần lớn là blocker của việc phát Media File ([#47](https://github.com/vantai162/Beko/issues/47), PR
[#141](https://github.com/vantai162/Beko/pull/141)–[#143](https://github.com/vantai162/Beko/pull/143) và
[#147](https://github.com/vantai162/Beko/pull/147)); số đo và thiết kế đầy đủ ở
[media-delivery](research/media-delivery.md).

## Còn mở

| Thấy gì | Đã biết | Cách xử lý hiện tại |
|---|---|---|
| Media server chết vài giây đúng lúc có người seek; server sống lại nhưng video của một Viewer đứng hơn 15 s | Gặp 2 trên khoảng 38 lượt đầu, không tái hiện trong 68 lượt có ghi chi tiết. Một lần chụp được: `readyState` 1 ở giây 404,9 dù buffer đã tới giây 435. Chưa rõ nguyên nhân, chưa rõ mất bao lâu thì tự hết | Chưa sửa. Lặp lại bằng `segment-playback-lab.sh <outdir> kill` |
| Tiếng vào muộn hàng phút so với hình: Viewer bị giằng giữa vị trí Room và chỗ có tiếng | Chrome không phát chỗ thiếu một track; muộn vài giây thì chỉ là một cú nhảy | Ghi là giới hạn đã biết |
| Cửa sổ sát lệnh Pause báo Skew 200–670 ms dù không ai lệch | `interpolatedSkewMs` nối frame trước và sau lúc dừng | Chưa sửa: coordinator dùng cùng thuật toán, baseline sẽ đổi theo ([recovery-baseline](research/recovery-baseline.md)) |
| HDR không hạ được xuống SDR | CPU chỉ đạt 0,53–0,57 lần thời gian thực | Khoá kèm lý do, còn "Chỉ âm thanh"; cần GPU |

## Codec và timestamp

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Hình lệch 2 frame (83 ms) sau Remux | Cờ `empty_moov` của FFmpeg làm mất mốc bắt đầu | Chốt bộ cờ bằng cổng đo PTS: 304/304 tổ hợp khớp trên FFmpeg 6.1.2 và 9.0.2 |
| Chrome từ chối DTS 5.1 sau khi đổi sang AAC | Bố cục kênh `5.1(side)` | Đưa về bố cục 5.1 chuẩn |
| Chrome không nhận AAC 7.1 | Giới hạn của trình duyệt | AAC tối đa 5.1; cần 7.1 thì dùng FLAC |
| MP3, AC-3, E-AC-3, DTS, TrueHD không phát được qua MSE | Chrome 159 chỉ nhận AAC, FLAC, Opus | Giữ hình gốc, chỉ Transcode tiếng |
| Biểu thức keyframe cho 1 keyframe trong 4 s thay vì 4 | Tính sai mốc bắt đầu của file | Sửa biểu thức, kiểm cả file có `start_time` khác 0 |

## Trình phát trên web

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Seek trong file dài bị treo | `MediaSource` chưa khai thời lượng nên Chrome bỏ qua cú seek ra ngoài phần đã tải | Đặt `duration` trước khi nạp |
| Seek giữa lúc đang nạp bị ghi đè; phim không bao giờ kết thúc | Lượt nạp cũ ghi đè vị trí mới; xoá buffer sau `endOfStream` làm nguồn mở lại | Mỗi lượt kiểm mình còn hiện hành không; hết phim thì không đụng buffer |
| Kẹt khi seek lúc media server tắt | Chờ sự kiện `seeked` của đoạn không còn | Dời thẳng tới vị trí Room |
| Lệnh treo mãi khi đổi cách phát | `play()` và seek trên thẻ `<video>` đã gỡ không bao giờ xong | `onVideo` bỏ cuộc khi thẻ bị thay, rồi nhập lại trên thẻ mới |
| File có track vào muộn 2 s không phát được | Chrome chờ mãi ở chỗ một track không có dữ liệu | Nhảy qua chỗ trống |
| Viewer lag 720p60 bị hạ thẳng xuống mức thấp nhất, và không lên lại được | Web gửi `videoMaxFps: 0` (giữ mọi frame), server hiểu là "không mức nào hợp" nên lấy mức cuối | Coi 0 như không giới hạn, có test ([#11](https://github.com/vantai162/Beko/issues/11)). Chỉ lab với file 60 fps mới lộ ra |
| Seek tới sát mép buffer trễ ~150 ms | Trình nạp ngủ hết nhịp 250 ms | Còn dưới 5 s phía trước thì nạp ngay; p99 cả lúc phát 173 → 60 ms |

| Rớt mạng gần 30 s rồi vào lại, Room không có lệnh mới: hình đứng (Viewer ở giây 62 khi phòng đã tới giây 107) | Vào lại vẫn gọi nạp trước nhưng không có cú seek theo sau, nên trình nạp chờ mãi ở vị trí đó | Không seek thì không nạp trước; ca Chrome `reconnect` canh cả lúc buffer gần cạn và đã cạn |
| Track vào muộn ở mốc như 1003 ms có thể làm seek lặp mãi (tái hiện bằng mô phỏng) | `currentTime` tính bằng giây: 1003 ms đọc lại thành 1002,9999 ms, tưởng vẫn ở chỗ trống | Cho dung sai 1 ms |

## Đồng bộ và Room

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Bấm Seek ngay sau Play thì video cả phòng đứng hơn 5 s | Seek thay lệnh Play trước mốc của nó, nhưng tưởng video đang chạy nên không gọi `play()` | `planCommand` xem video có chạy thật không; [#145](https://github.com/vantai162/Beko/pull/145) cũng gọi `play()` sau seek |
| Server Stream: mạng một Viewer xấu đi thì họ đứng sớm hơn phòng ~300 ms trong khoảng 8 s | Mức yêu cầu bị chặn theo đệm hiện có, mà đệm cạn đúng lúc cần tăng | Chỉ chặn chiều giảm: đỉnh Skew 263–308 → 93–130 ms ([server-stream-sync](research/server-stream-sync.md)) |
| Server Stream: hình khớp mà tiếng của Viewer Slow-4G vẫn trễ hơn phòng | Độ trễ chung chỉ tính theo hình, trong khi tiếng cần đệm nhiều hơn | Tính cả tiếng: Skew tiếng 70 → 28 ms, cả phòng trễ thêm ~170 ms |
| Late join và reconnect chậm thêm 0,3 s | `pingLoop` chỉ đếm 250 ms sau khi xong mẫu trước, cộng dồn 8 mẫu | Tính nhịp từ lúc bắt đầu mẫu: 3,3 → 2,9 s |
| Viewer hiện mãi là "Joining" trên máy người khác; lab dừng ở 45 s | Hai lượt gửi danh sách Viewer chồng nhau, bản cũ tới sau bản mới | Gửi xong mà danh sách đã đổi thì gửi lại (`SendViewersAsync`) |
| Cả phòng rời đi quá 60 s, hoặc server restart mà Host cũ không quay lại: người vào lại không ai là Host, phải dùng admin password để nhận | Hạn grace bị xoá khi hết giờ dù không còn ai để nhận quyền; restart thì không có đợt grace nào chạy | Viewer vào lại trước mở một đợt grace mới; Host không về kịp thì quyền chuyển cho Viewer đang ở trong Room |
| Restart coordinator lúc đang Direct Play mất hơn 10 s; phim chạy tiếp rồi cả phòng nhảy lùi 10 s | Lúc tắt, Kestrel chờ mọi yêu cầu xong, mà yêu cầu tải file phim còn dở tới hết phim, nên Docker phải SIGKILL sau 10 s | Bắt đầu tắt thì cắt ngay các yêu cầu tải file; trình duyệt tự xin tiếp. Restart 10,4 → 0,46 s, không còn nhảy lùi |
| Video chạy tiếp khi Room đã Pause | Pause tới lúc một cú seek còn chờ dữ liệu; seek xong thì lệnh cũ vẫn gọi `play()` | Kiểm lệnh còn hiện hành sau khi seek xong |
| Đang xem bình thường, chọn mức khác lúc server hết chỗ thì mất hình | Chỉ xét bản đang chạy không cao hơn mức xin, bỏ quên bản đang giữ | Giữ bản đang xem, trừ khi vượt trần hoặc máy không giải mã được |
| Vẫn xem bản gốc mà cả phòng nhận báo "bị hạ" | Suy từ ngân sách upload chung thay vì từ thứ Viewer thật sự được cấp | Chỉ báo theo thứ được cấp |
| Báo "server mã hoá chậm" ở đầu mỗi bản Transcode | Tính cả ~3,3 s ffmpeg mở file vào tốc độ | Đo từ đoạn đầu tiên |
| Encode Slot có thể không bao giờ được nhả | Bộ đếm cộng trừ sai ngay khi mất một lần nhả | Tính lại từ playback ticket ([ADR 0004](adr/0004-encode-slots-from-playback-tickets.md)) |

## Lab và phép đo

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Frame lệch 1 so với timestamp, lúc có lúc không | `requestVideoFrameCallback` có thể gọi trễ một vsync (suy luận) | Đọc hình và timestamp từ cùng một `VideoFrame` |
| Video đứng gần hết khi chạy nhiều Chrome trên macOS | Hàng trăm luồng tiếng làm `coreaudiod` kẹt ở ~280% CPU | Chạy headless với `--disable-audio-output` |
| Mọi lượt đo hạ chất lượng bị loại vì hết CPU | Hai phòng 60 fps song song; Chrome sót lại từ lượt hỏng trước; một lab khác chạy cùng máy | Chạy `--parallel 1`, lab tắt mọi Chrome của mình khi thoát, đợi lab kia xong |
| Lab Server Stream chạy 4 lượt song song cho Skew cao gấp nhiều lần và mất nửa số frame | 20 Chrome làm quá tải máy 12 luồng (load 49) | Bỏ số đo, chạy 2 lượt; báo cáo có cột "Frame thiếu" để thấy ngay |
| Lúc mới phát chỉ đo được một nửa số frame | Script bấm Play khi Viewer còn đang Joining | Chờ hết Joining rồi mới bấm; báo hỏng khi có Viewer đứng hình |
| Ca sau hỏng theo ca trước | Ca hỏng không chờ nhả Encode Slot và upload | Luôn chờ nhả, kể cả khi hỏng |
| Bấm nhầm mức chất lượng bên cạnh (nghi vấn) | Danh sách còn xê dịch lúc lấy toạ độ | Chờ vị trí đứng yên và kiểm phần tử dưới điểm bấm |
| Lab bị ngắt lúc tạo file phim thì lần sau hỏng | Còn sót `.tmp.mp4`: `ffmpeg` không ghi đè mà vẫn thoát mã 0, nên file dở được đổi tên thành `source.mp4` | Thêm `-y` để luôn tạo lại. Máy đã dính thì xoá `web/lab/media/multi-viewer/` một lần |
| E2E persistence hỏng sau khi rebase | Nó chạy bản build Release cũ | `dotnet build Beko.slnx -c Release` trước khi chạy |
| E2E Away lỗi `'' is not a valid URL` | Chuyển trang bằng đường dẫn tương đối khi tab còn là `about:blank` | Dùng URL đầy đủ |

## Test tự động

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Test chuyển quyền Host lúc đạt lúc hỏng trên CI | Đồng hồ giả bị đẩy qua hạn trước khi server kịp thấy Host rời, nên hạn không bao giờ tới | Chờ sự kiện bắt đầu grace rồi mới đẩy đồng hồ |

## Môi trường và quy trình

| Thấy gì | Vì sao | Cách giải quyết |
|---|---|---|
| Mở Beko bằng `http://<địa chỉ mạng>` thì nút "Copy link mời" luôn báo lỗi, dù ở `localhost` vẫn chạy | Trình duyệt chỉ cho `navigator.clipboard` trên HTTPS và `localhost` | `lib/copyText.ts` dùng `execCommand("copy")` khi trang không an toàn; hết cần khi có HTTPS ([#77](https://github.com/vantai162/Beko/issues/77)) |
| Kết quả trên máy khác trong container | Image chạy FFmpeg 6.1.2, máy dev 9.0.2 | Cổng đo phải đạt trên cả hai bản |
| Mở Beko qua tên miền thì nhận 403 | Compose chạy Vite dev server, mà Vite chỉ nhận `localhost` và địa chỉ IP trong header Host | Compose phục vụ bản build production bằng Caddy, nhận mọi Host và có HTTPS; Vite chỉ còn ở `compose.dev.yaml` ([#77](https://github.com/vantai162/Beko/issues/77)) |
| Media server không chạy trong Compose | Binary nằm ở `/media`, trùng volume | Chuyển sang `/usr/local/bin/beko-media`, thêm volume cache |
| PR xung đột nhiều lần khi đang kiểm | `main` nhận #144, #145, #146 và #148 trong lúc đo dài | Rebase rồi chạy lại test, E2E, ca Chrome và lab trước khi đẩy |
| `dotnet restore` lỗi `NU5037: The package is missing the required nuspec file` | Sandbox đặt `NUGET_PACKAGES` vào thư mục cache tạm bị hỏng | Đặt `$env:NUGET_PACKAGES = "C:\Users\<user>\.nuget\packages"` rồi chạy lại `dotnet test` |
| `LibraryControllerTests.MediaFilesListsVideosInTheMediaFolderForAdminOnly` fails trên Windows: tìm thấy `.an.mp4` trước `anime/tap-1.MKV` | `Directory.EnumerateFiles` trên Windows không ẩn file bắt đầu bằng `.`, khác Linux | Chạy test trên Linux (CI) để xác nhận; không đổi code vì hành vi lọc của `lib/library.ts` đúng trên môi trường production Linux |
| `go test ./internal/analysis` và `./internal/api` fails trên Windows: `exec: "...\ffprobe": executable file not found in %PATH%` dù đã thêm FFmpeg WinGet vào PATH | Test dùng `t.Setenv("PATH", ...)` để chèn ffprobe/ffmpeg giả; trên Windows `os/exec.LookPath` không tìm executable không có đuôi `.exe` trong PATH được `t.Setenv` ghi đè (tạo file `ffprobe` không đuôi) | Chạy bộ test này trên Linux (CI); các package thuần `rtc`, `playout`, `encode`, `stream` và test fanout mới chạy pass trên Windows |
| `prettier --check .` / `dotnet format --verify-no-changes` báo lệch hàng trăm file chưa từng sửa trên Windows | Checkout dùng CRLF, Prettier/formatters mong LF | Chỉ kiểm tra file đã sửa (`dotnet format --include ...`); không chạy `--write` trên toàn repo để tránh nhiễu diff |
