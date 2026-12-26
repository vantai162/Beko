# Lab tự động nhiều Viewer

Một lệnh mở N Chrome (mặc định 5, headless) vào cùng một Room của app thật, chạy từng kịch bản dưới từng Sync Policy,
rồi ra p99 Skew của cặp Viewer xấu nhất và thời gian hồi phục, ghi ra file so được giữa các lần chạy
([#21](https://github.com/vantai162/Beko/issues/21), epic [#18](https://github.com/vantai162/Beko/issues/18)). Đây là
công cụ đo của các issue sau: baseline thời gian hồi phục
([#22](https://github.com/vantai162/Beko/issues/22)), Media File ([#47](https://github.com/vantai162/Beko/issues/47)),
Degrade then Skip ([#11](https://github.com/vantai162/Beko/issues/11)).

## Chạy

```bash
scripts/lab.sh run                                   # mọi cách phát × kịch bản × Sync Policy, 5 Viewer, ~1 giờ
scripts/lab.sh run --playback mixed --scenarios steady     # chỉ phòng trộn Direct Play, Remux và Transcode
scripts/lab.sh run --scenarios seek,reconnect --policies free --repeat 3
scripts/lab.sh compare lab-results/<mới>/summary.json      # so với baseline thời gian hồi phục (#22)
scripts/lab.sh compare lab-results/<cũ>/summary.json lab-results/<mới>/summary.json
```

Cần Chrome hoặc Edge (`CHROME=<đường dẫn>` nếu không ở `PATH`), Node 22+, .NET 10 SDK, Go 1.27, `ffmpeg` và `ffprobe`,
`npm install` trong `web/`. Máy không có Go: đặt `MEDIA_BIN` là đường dẫn media server đã build.

Mặc định `lab.sh` tự dựng một media server và một coordinator riêng (file SQLite tạm, admin password ngẫu nhiên, cổng trống,
`BEKO_MAX_ROOMS=1000` vì mỗi lượt một Room) và Vite dev, rồi dọn khi xong; không đụng `beko.db` hay service đang chạy.
`--attach` dùng service có sẵn, cần `BASE_URL`, `API_URL`, `BEKO_ADMIN_PASSWORD`, `LAB_MEDIA_PATH`, `LAB_MIXED_MEDIA_PATH` và `LAB_LADDER_MEDIA_PATH` (đường dẫn của ba
file lab trong thư mục media của instance) và đủ chỗ cho số Room sẽ tạo.

| Tuỳ chọn | Mặc định | |
|---|---|---|
| `--scenarios` | mọi kịch bản | Danh sách cách nhau bởi dấu phẩy, tên ở bảng dưới |
| `--policies` | `waitForAll,degradeThenSkip,free` | Free là nhóm đối chứng ([sync-policy.md](product/sync-policy.md) mục 3) |
| `--playback` | `direct,mixed` | `direct`: mọi Viewer Direct Play. `mixed`: hai người đầu Direct Play, người cuối Transcode hình, còn lại Remux |
| `--viewers` | 5 | Viewer đầu là Host |
| `--repeat` | 1 | Số lượt mỗi tổ hợp × kịch bản; số đo các lượt được gộp |
| `--parallel` | 1 | Số Room chạy cùng lúc trên cùng coordinator; 2 vừa sức máy 11 nhân, 3 làm hết CPU |
| `--steady-s` | 60 | Thời lượng của các kịch bản phát liên tục |
| `--mode` | `headless` | `headed` mở cửa sổ thật (xem "Giới hạn") |
| `--out` | `lab-results/<giờ UTC>` | Thư mục kết quả; `lab-results/` bị gitignore |

`compare` in bảng chênh lệch theo từng tổ hợp; chỉ đưa một file thì so với baseline
[`scripts/lab/recovery-baseline.json`](../scripts/lab/recovery-baseline.json). Lệnh thoát mã 1 khi trung bình một loại hồi
phục tăng quá ngưỡng `RECOVERY_INCREASE_LIMITS_MS` ([recovery-baseline.md](research/recovery-baseline.md)), hoặc khi một
số đo có ở lần trước mà lần này không có. Ngưỡng tính cho lần mới có ≥ 4 lượt mỗi ô. `--max-p99-increase-ms N` gác thêm
p99 Skew lúc ổn định.

Lab canh CPU của máy trong lúc chạy kịch bản: lượt nào có hơn 1/30 thời lượng (ít nhất 2 giây) CPU rảnh dưới 10% thì bị bỏ và chạy lại sau, vì lúc
đó số đo nói về máy lab chứ không về Beko. `rejectedRuns` trong `summary.json` ghi số lượt đã bỏ.

## Kịch bản

Mọi tổ hợp (Delivery Mode, Source, cách phát) có trong app chạy với mọi Sync Policy. Hiện có (Client Playback, Media File) với
hai cách phát.

`direct`: mọi Viewer Direct Play cùng một file từ server (`web/lab/media/multi-viewer/source.mp4`, 90 s, 640×360 24 fps H.264 + AAC,
~900 kbit/s, tạo bằng `ffmpeg` cùng công thức với `playout-lab.sh`). Baseline cũ hơn #47 đo với file nằm sẵn trên máy
từng Viewer.

`mixed`: cùng một file nhưng mỗi người nhận một cách ([#47](https://github.com/vantai162/Beko/issues/47)). File này có số thứ tự
frame in thành dải ô ở mép trên. Máy lab nào cũng Direct Play được, nên lab sửa cách phát trong yêu cầu `OpenPlayback` của trang;
từ đó trở đi là đường thật. Mỗi Viewer cứ 6 frame đọc số in trong hình một lần rồi so với timestamp của chính frame đó. Cột "Frame lệch số
in" phải là 0: khi đó Skew theo timestamp cũng là Skew theo số thứ tự frame, kể cả với người đang Transcode.

Khi có cặp mới (Server Stream, External URL), thêm vào `COMBINATIONS` trong `scripts/lab/lab.mjs` và cách vào Room tương ứng.

| Kịch bản | Làm gì | Đo |
|---|---|---|
| `steady` | Host bấm Play, phát `--steady-s` giây | p99 Skew lúc ổn định |
| `seek` | Phát 10 s, rồi Host seek 6 lần (40, 15, 70, 5, 55, 30 s), cách nhau 8 s | Hồi phục sau seek |
| `pauseResume` | Phát 10 s, rồi 4 lần: Pause 4 s, Play, phát 8 s | Hồi phục sau resume |
| `lateJoin` | N−3 Viewer phát 10 s, rồi 3 Viewer cuối lần lượt vào (Joining), cách nhau 8 s | Hồi phục của người vào muộn |
| `reconnect` | Phát 10 s, rồi 3 lần Viewer cuối đóng trang 3 s và vào lại cùng token | Hồi phục sau reconnect |
| `throttle` | Mạng của Viewer cuối bị bóp 600 kbit/s, trễ 150 ms (dưới bitrate của file) | Lagging, đợt chờ, Skew khi mạng yếu |
| `slowViewer` | Chrome của Viewer cuối chạy chậm 6 lần (`Emulation.setCPUThrottlingRate`) | Skew và Lagging khi máy yếu |

| `degradeLadder` | `ladder.mp4` (420 s, 720p60, ~5 Mbit/s). Viewer cuối bị bóp 300 kbit/s tới khi bị nhảy, rồi mạng tốt lại tới khi về mức đã chọn; ~5 phút mỗi lượt. Chỉ `direct`, Degrade then Skip và Wait for All | Thứ tự hạ, nhảy, lên lại ([degrade-then-skip](research/degrade-then-skip.md)) |
| `degradeOff` | Như trên nhưng Viewer cuối tắt "Cho phép tạm hạ khi bị lag". Chỉ `direct`, Degrade then Skip | Chỉ bị nhảy, không bị hạ |

Hai kịch bản `degrade*` tự kiểm timeline (`scripts/lab/degrade.mjs`): độ phân giải trước fps, nhảy chỉ sau mức cuối, lên từng mức, về đúng
mức đã chọn, và Room không có lệnh nào ngoài Play của Host (Wait for All: không dừng lại nữa sau lần hạ đầu tiên). Sai thì in ra và lab thoát mã 1. Chạy với `--parallel 1`: hai phòng 60 fps
cùng lúc làm hết CPU máy 11 nhân.

Nhịp (10 s khởi động, 8 s giữa hai lệnh) là lựa chọn của lab, đủ để sau mỗi lệnh còn ≥ 5 s phát ổn định. Mỗi lượt
một Room mới và Chrome profile mới. Vào Room như người dùng đã nhớ danh tính: token và tên trong `localStorage`, bấm
nút thật qua CDP (`scripts/lab/viewer.mjs`), không gọi hub trực tiếp.

## Số đo

Mọi số đọc từ timeline Skew mà coordinator ghi trong lúc chạy (#20), dùng lại đúng thuật toán của app
(`web/src/lib/skew/`): mỗi Viewer gửi thời điểm frame lên màn hình (rVFC, 10 Hz, giờ server), lab tính Skew theo cặp
trên cửa sổ 500 ms như `Skew.SkewWindowMs` của coordinator, lấy cặp xấu nhất mỗi cửa sổ.

- **p99 ổn định**: p99 của |Skew cặp xấu nhất| trên các cửa sổ "ổn định": nằm trọn sau lệnh, vào/rời Room, Lagging
  hay Joining gần nhất ≥ 5 s ([skew-measurement.md](research/skew-measurement.md), mục "Độ dài cửa sổ"). Đây là chỉ số
  (1) của [skew-targets.md](product/skew-targets.md).
- **p99 cả lúc phát**: như trên nhưng mọi cửa sổ sau lệnh Play đầu tiên, để thấy cả lúc vừa seek hay vừa có người vào.
- **Hồi phục** (chỉ số (2), metric của [sync-policy.md](product/sync-policy.md) mục 24): `seek`, `resume` từ lúc
  lệnh phát ra tới lúc mọi Viewer đang xem báo In sync (Viewer chưa từng rời In sync tính 0); `lateJoin`, `reconnect` từ lúc
  người đó vào Room tới lần đầu họ báo In sync. Sau seek và resume có thêm 1 s giữ lệch nhỏ trước khi báo In sync
  ([sync-zones.md](research/sync-zones.md)). `seekSkew`, `resumeSkew`: từ lệnh tới đầu chuỗi cửa sổ liền nhau đầu tiên
  mà cặp xấu nhất dưới trần ~100 ms suốt 2 s, cùng cách đo với [client-playback-sync.md](research/client-playback-sync.md)
  mục 3. Mỗi loại ghi p50, p95, p99, max và số lần không hồi phục trước lệnh kế tiếp.
- **Lagging**, **Đợt chờ**: số lần Viewer báo Lagging và số đợt chờ Wait for All mở trong lượt.

Phần cuối mỗi lượt (đóng Chrome làm Viewer rời Room) không tính: lab cắt timeline tại lúc kịch bản xong. Logic thuần
nằm trong `web/src/lib/skew/lab.ts` và `recovery.ts`, có unit test.

## Kết quả

Mỗi lần chạy ghi vào thư mục kết quả:

- `summary.json`: máy, commit, phiên bản Chrome, chế độ, số Viewer, rồi mỗi dòng một tổ hợp × kịch bản với phân phối
  Skew và từng loại hồi phục. `compare` đọc file này.
- `summary.md`: cùng nội dung dạng bảng.
- `timelines/*.ndjson`: timeline gốc của từng lượt, đọc lại bằng `scripts/skew-report.sh`.

### Lần chạy đầu

> Bảng này có trước #22: số hồi phục theo In sync sau seek và resume tính từ lúc lệnh có hiệu lực, thấp hơn metric 500 ms,
> và mỗi lượt chỉ có một late join. Baseline hiện hành: [recovery-baseline.md](research/recovery-baseline.md).

2026-12-22, `scripts/lab.sh run` mặc định: 5 Viewer, Chrome 159 headless, 1 lượt mỗi ô, `--steady-s 60`, Linux
16 CPU. Headless nên đây là mốc để so giữa các lần chạy, chưa phải số đưa vào báo cáo (xem "Giới hạn"). ms; hồi phục
p50 / p95; "chưa về": percentile rơi vào lần chưa về In sync trước lệnh kế tiếp.

| Sync Policy | Kịch bản | p99 ổn định | p99 cả lúc phát | Lagging | Đợt chờ | Hồi phục (In sync) | Hồi phục (Skew < 100 ms) |
|---|---|---|---|---|---|---|---|
| Wait for All | steady | 57 | 57 | 0 | 0 | | |
| Wait for All | seek | 67 | 60 | 0 | 0 | seek 3 742 / 4 238 | 334 / 482 |
| Wait for All | pauseResume | 54 | 61 | 0 | 0 | resume 6 019 / chưa về | 296 / 302 |
| Wait for All | lateJoin | 58 | 58 | 0 | 0 | 3 123 | |
| Wait for All | reconnect | 50 | 47 | 0 | 0 | 3 249 / 3 296 | |
| Wait for All | throttle | 2 239 | 2 167 | 13 | 1 | resume chưa về | 318 |
| Wait for All | slowViewer | 46 | 49 | 0 | 0 | | |
| Degrade then Skip | steady | 53 | 53 | 0 | 0 | | |
| Degrade then Skip | seek | 50 | 50 | 0 | 0 | seek 2 080 / 3 499 | 341 / 487 |
| Degrade then Skip | pauseResume | 58 | 283 | 0 | 0 | resume 0 / chưa về | 135 / 144 |
| Degrade then Skip | lateJoin | 50 | 50 | 0 | 0 | 3 182 | |
| Degrade then Skip | reconnect | 58 | 46 | 0 | 0 | 3 293 / 3 358 | |
| Degrade then Skip | throttle | (2 cửa sổ) | 2 447 | 18 | 0 | | |
| Degrade then Skip | slowViewer | 58 | 146 | 0 | 0 | | |
| Free | steady | 2 | 2 | 5 | 0 | | |
| Free | seek | 17 | 19 | 5 | 0 | seek chưa về | 255 / 492 |
| Free | pauseResume | 11 | 437 | 25 | 0 | resume chưa về | 30 / 33 |
| Free | lateJoin | 85 | 83 | 4 | 0 | 3 163 | |
| Free | reconnect | 128 | 125 | 5 | 0 | 3 238 / 3 434 | |
| Free | throttle | 3 783 | 3 783 | 5 | 0 | | |
| Free | slowViewer | 10 | 10 | 5 | 0 | | |

Đọc kết quả:

- **Không bóp mạng thì cả hai policy có chống spoil đều dưới trần ~100 ms** (p99 ổn định 46–67 ms), kể cả khi một
  Viewer chạy chậm CPU 6 lần. Wait for All không mở đợt chờ nào ngoài kịch bản `throttle`.
- **Free thấp hơn khi mọi máy như nhau**: cùng máy, cùng file, cùng lệnh hẹn giờ thì không ai lệch ai (p99 2 ms),
  trong khi Drift Correction phản ứng với nhiễu đo của headless (rVFC lệch cả chục ms, xem "Giới hạn") và tự tạo
  lệch nhỏ. Free tụt hẳn khi có người vào muộn, reconnect (85–128 ms, không có gì kéo về) hay mạng yếu (3,8 s). Dưới Free
  mọi Viewer báo Lagging ngay sau Play và ở đó suốt lượt: Drift Correction tắt nên ai cũng chậm hơn playhead như nhau.
  Cần chạy lại `--mode headed` trước khi kết luận Drift Correction làm tăng Skew khi máy đồng đều.
- **Mạng yếu** (`throttle`): Wait for All chờ Viewer bị bóp ~2 s, họ lag lại 3,8 s sau đó nên rơi về Degrade then Skip
  (sync-policy.md mục 7) và phòng không chờ nữa; Skew của cả lượt vì vậy vẫn cao (p99 2,2 s); Degrade then Skip không chờ ai, Viewer bị bóp liên tục Lagging (18 lần) và
  gần như không còn cửa sổ ổn định. Phần hạ chất lượng thuộc #11 nên ở đây chỉ có nhảy.
- **Hồi phục theo In sync chậm hơn hồi phục theo Skew nhiều lần** (seek 2–4 s so với 0,3–0,5 s): mốc In sync gồm 1 s
  giữ lệch nhỏ và vòng Drift Correction, còn Skew giữa các Viewer về dưới 100 ms gần như ngay. Một lần resume dưới mỗi
  policy chưa về In sync trong 8 s trước lệnh kế tiếp; phân phối đầy đủ ở [recovery-baseline.md](research/recovery-baseline.md).

### Phòng trộn ba cách phát (#47)

2026-12-26, `scripts/lab.sh run --playback mixed --scenarios steady,seek,pauseResume,lateJoin,reconnect --repeat 4`: 2 Direct Play, 2 Remux,
1 Transcode hình, Chrome 159 headless, FFmpeg 9.0.2, Apple M3 Pro 11 CPU. ms; hồi phục p50 / p95.

| Sync Policy | Kịch bản | p50 ổn định | p99 ổn định | Frame lệch số in | Hồi phục (In sync) | Hồi phục (Skew < 100 ms) |
|---|---|---|---|---|---|---|
| Wait for All | steady | 34 | 60 | 0/4 774 |  |  |
| Wait for All | seek | 29 | 60 | 0/4 620 | 3 180 / 4 540 | 239 / 456 |
| Wait for All | pauseResume | 29 | 301 (*) | 0/3 411 | 0 / 6 979 | 305 / 481 |
| Wait for All | lateJoin | 27 | 56 | 0/1 994 | 3 286 / 3 309 |  |
| Wait for All | reconnect | 34 | 57 | 0/3 031 | 3 308 / 3 365 |  |
| Degrade then Skip | steady | 27 | 59 | 0/4 853 |  |  |
| Degrade then Skip | seek | 32 | 60 | 0/4 650 | 3 969 / 4 557 | 208 / 457 |
| Degrade then Skip | pauseResume | 29 | 58 | 0/3 408 | 0 / 5 527 | 219 / 321 |
| Degrade then Skip | lateJoin | 16 | 52 | 0/2 003 | 3 312 / 3 328 |  |
| Degrade then Skip | reconnect | 31 | 55 | 0/3 041 | 3 322 / 3 350 |  |
| Free | steady | 18 | 37 | 0/4 878 |  |  |
| Free | seek | 19 | 33 | 0/4 741 | chưa về | 282 / 462 |
| Free | pauseResume | 15 | 27 | 0/3 423 | chưa về | 372 / 452 |
| Free | lateJoin | 114 | 138 | 0/2 010 | 3 310 / 3 332 |  |
| Free | reconnect | 36 | 140 | 0/3 062 | 3 312 / 3 357 |  |

(*) Không phải lệch hình. Hai cửa sổ sát lệnh Pause bị nội suy nối frame cuối trước khi dừng với frame đầu sau 4 s dừng; cùng lúc đó không
Viewer nào lệch nhịp phòng quá 150 ms. Phòng toàn Direct Play cũng có loại cửa sổ này.

Chạy lại seek và pauseResume sau khi sửa lệnh Seek tới trước mốc của Play (4 lượt, p50 / p99 ổn định, 0 frame lệch số in):
Wait for All 34 / 58 và 29 / 58; Degrade then Skip 31 / 59 và 31 / 63. Có 1–2 lần seek hoặc resume mỗi ô không về In sync trước lệnh kế
tiếp, như bảng trên; Skew vẫn về dưới 100 ms trong ≤ 0,5 s.

- Late join và reconnect trong bảng đo trước khi sửa nhịp đo clock; sau khi sửa, phòng toàn Direct Play từ 3,3 còn 2,9 s
  ([recovery-baseline](research/recovery-baseline.md)).
- **Có người Transcode, Skew không vỡ**: 53 899 frame đã đọc, không frame nào lệch số in trong hình. Wait for All và Degrade then Skip có p99 ổn định
  52–60 ms.
- **p50 là 16–34 ms**, có ô hơi trên mục tiêu 30 ms. Đo xen kẽ cùng buổi, kịch bản `steady`: phòng toàn Direct Play p50 30, p99 58 ms; phòng trộn
  31 và 56 ms. Chênh lệch này không đến từ Remux hay Transcode.
- **Free vượt 100 ms sau late join và reconnect** (138–140 ms), như trước #47: không có gì kéo người vào sau về nhịp chung.

## Giới hạn

- **Cùng một máy**: N Chrome, coordinator và Vite chung CPU, chung đồng hồ. Clock sync gần như hoàn hảo (RTT ~1 ms),
  nên lab không đo được sai số clock sync qua mạng thật; `netem-proxy.mjs` của
  [client-playback-sync.md](research/client-playback-sync.md) là chỗ đo phần đó. Viewer chạy chậm hay bị bóp mạng vẫn
  tranh CPU với các Viewer khác.
- **Headless không đại diện cho con số tuyệt đối**: `--headless=new` không có màn hình thật, vsync giả 16,7 ms, rVFC
  bỏ frame và `expectedDisplayTime` lệch, sai số có lượt cả chục ms
  ([skew-measurement.md](research/skew-measurement.md), mục "Đọc kết quả"). Dùng headless để so giữa các lần chạy (chống
  regression) và để thấy hành vi (Lagging, đợt chờ, hồi phục); số đưa vào `docs/scenarios.md` nên chạy `--mode headed`
  với cửa sổ không bị che. `compare` cảnh báo khi hai lần chạy khác chế độ, số Viewer hay máy.
- **Không có GPU**: ở headless, `SystemInfo.getInfo` của Chrome 159 trên máy lab báo `video_decode`, `gpu_compositing`
  và `rasterization` đều `disabled_software`: giải mã và vẽ bằng CPU. Chậm CPU 6 lần làm chậm cả giải mã, không giống
  hệt một máy yếu thật có giải mã phần cứng.
- **Headless không phát ra thiết bị âm thanh thật** (`--disable-audio-output`): hàng trăm luồng âm thanh của lab từng làm
  `coreaudiod` trên macOS kẹt ở ~280% CPU, và video đi theo đồng hồ âm thanh nên gần như đứng. Độ trôi của đồng hồ âm thanh
  từng máy vì vậy không có trong số đo.
- **Reconnect là đóng trang rồi mở lại**, không phải mất mạng giữa chừng: SignalR đóng ngay nên coordinator thấy Viewer
  rời Room tức thì. Mất mạng thật (kết nối treo tới khi hết timeout) chưa giả lập.
- **Mạng yếu chỉ áp cho việc tải Media File** (`Network.emulateNetworkConditions` trên HTTP); kết nối SignalR không bị
  bóp. Độ trễ lệnh qua mạng xa đo ở `netem-proxy.mjs`.
- **Viewer đứng hình không có Skew trong cửa sổ đó**: Skew ghép frame theo `mediaTime`, người đứng hình không có frame
  mới nên cặp của họ không vào cửa sổ. Lúc đó xem số Lagging, đợt chờ và thời gian hồi phục, không chỉ p99.
- **`--attach` với coordinator ở máy khác**: lab cắt timeline theo giờ máy chạy lab; lệch đồng hồ giữa hai máy làm lệch
  điểm cắt cuối lượt.
- Perceived Skew (loa, tai nghe) và M1–M5 cần phần cứng, ngoài phạm vi của lab
  ([skew-targets.md](product/skew-targets.md)).
