# Baseline thời gian hồi phục

Issue: [#22](https://github.com/vantai162/Beko/issues/22). Thuật ngữ theo [`CONTEXT.md`](../../CONTEXT.md). Metric:
[sync-policy](../product/sync-policy.md) mục 24. Công cụ đo: [lab nhiều Viewer](../lab.md)
([#21](https://github.com/vantai162/Beko/issues/21)).

Code: [`skew/recovery.ts`](../../web/src/lib/skew/recovery.ts) (thời gian hồi phục từ timeline),
[`skew/lab.ts`](../../web/src/lib/skew/lab.ts) (`recoveryDistribution`, `RECOVERY_INCREASE_LIMITS_MS`,
`compareLabResults`), baseline [`scripts/lab/recovery-baseline.json`](../../scripts/lab/recovery-baseline.json).

## Câu hỏi

Thời gian hồi phục sau seek, resume, late join, reconnect hiện là bao nhiêu cho từng (Delivery Mode, Source, Sync
Policy), và tệ đi bao nhiêu thì lab phải báo?

## Tóm tắt kết luận

- **Late join và reconnect: 3,0 s, rất đều** (p95 ≤ 3,1 s) dưới mọi Sync Policy: gần hết là 8 mẫu clock (~2 s,
  `JOIN_MIN_CLOCK_SAMPLES`) cộng 1 s chuẩn bị nhập vào (`JOIN_PREPARE_MS`).
- **Seek: p50 2,5–2,9 s, p95 5,0–5,4 s**. **Resume: p50 0, p95 6,9 s**: quá nửa số lần không ai rời In sync, khoảng 1/3
  số lần có người mất 4–7 s. Wait for All và Degrade then Skip như nhau trong sai số.
- **Free không về In sync** sau seek và resume (0/80): Drift Correction tắt nên lệch so với playhead không được kéo về.
  Skew giữa các Viewer vẫn nhỏ.
- **Skew về dưới 100 ms trong ≤ 0,5 s** ở mọi policy, tức trong một cửa sổ đo: người xem gần như không thấy lệch nhau
  trong lúc trạng thái còn ghi Correcting.
- **Lab gác trung bình, không gác p95** (mục "Ngưỡng").

## Phép đo

- **Bắt đầu**: lúc lệnh phát ra. Timeline ghi lệnh ở mốc có hiệu lực, muộn hơn `leadMs` (500 ms trên lab), nên phải trừ
  lại. Trước #22 code quên trừ: mọi số hồi phục theo In sync sau seek và resume công bố trước đó thấp hơn metric 500 ms.
  Late join và reconnect tính từ lúc vào Room, không bị ảnh hưởng.
- **Kết thúc**: lúc Viewer cuối cùng đang xem báo In sync (late join, reconnect: chính người đó). Sau seek và resume, số này
  gồm 1 s giữ lệch nhỏ trước khi báo ([sync-zones](sync-zones.md)); Viewer không rời In sync tính 0. Late join và reconnect
  không qua bước giữ đó: Viewer báo In sync ngay khi nhập vào.
- **"Chưa về"**: không về trước lệnh kế tiếp, cách 8 s. Xếp là lâu nhất trong percentile, tính bằng 8 s trong trung bình.
- **Không tính là resume**: lệnh Play đầu tiên, và lệnh phát lại do một đợt chờ của Wait for All kết thúc.
- **`seekSkew`, `resumeSkew`**: từ mốc lệnh có hiệu lực tới khi cặp xấu nhất dưới 100 ms suốt 2 s
  ([client-playback-sync](client-playback-sync.md) mục 3).

Sai số của phép đo: trạng thái tính mỗi 100 ms (`ZONE_TICK_MS`) nên số theo In sync có độ phân giải ~100 ms. `seekSkew`
và `resumeSkew` chỉ có độ phân giải một cửa sổ 500 ms: giá trị trải gần đều 0–500 ms, đọc là "dưới nửa giây".

**Môi trường**: 2026-12-24, 5 Viewer Chrome 159 headless trên một máy (Apple M3 Pro, 11 nhân, macOS 26.7), mạng loopback,
8 lượt mỗi ô, một Room một lúc, 96 lượt trong khoảng 100 phút.

## Số đo

(Client Playback, Media File), ms. Đây là tổ hợp duy nhất app phát được.

| Sync Policy | Sau | Số lần | p50 | p95 | Trung bình | Chưa về |
|---|---|---|---|---|---|---|
| Wait for All | seek | 48 | 2 865 | 4 996 | 3 300 | 1 |
| Wait for All | resume | 32 | 0 | 6 880 | 1 863 | 1 |
| Wait for All | late join | 24 | 3 010 | 3 041 | 3 002 | 0 |
| Wait for All | reconnect | 24 | 2 990 | 3 031 | 2 986 | 0 |
| Degrade then Skip | seek | 48 | 2 462 | 5 354 | 3 069 | 1 |
| Degrade then Skip | resume | 32 | 0 | 6 929 | 1 656 | 0 |
| Degrade then Skip | late join | 24 | 3 014 | 3 054 | 3 010 | 0 |
| Degrade then Skip | reconnect | 24 | 2 994 | 3 035 | 2 996 | 0 |
| Free | seek | 48 | chưa về | chưa về | (8 000) | 48 |
| Free | resume | 32 | chưa về | chưa về | (8 000) | 32 |
| Free | late join | 24 | 3 016 | 3 049 | 3 016 | 0 |
| Free | reconnect | 24 | 3 003 | 3 043 | 2 999 | 0 |

Skew cặp xấu nhất về dưới 100 ms: seek p50 213–247, p95 450–459; resume p50 117–271, p95 456–488.

**Vì sao seek và resume có đuôi dài.** Số của phòng là số của người chậm nhất trong 5 người. Tính riêng từng Viewer sau
resume, chỉ khoảng 7–8% số lần chậm (3–8 s) và thường chỉ một người mỗi lệnh; với 5 người thì khoảng 1/3 số lệnh dính ít nhất
một người. Seek cũng vậy: đa số Viewer về trong 1–3 s, số còn lại 3–6 s. Chưa tìm nguyên nhân (xem "Câu hỏi còn mở").

## Phương án gác regression

| Phương án | Ưu | Nhược |
|---|---|---|
| p95 tăng quá N ms | Đúng con số công bố | Phân phối hai nhóm: p95 rơi vào nhóm chậm hay "chưa về" tuỳ vài mẫu, nhảy cả giây hoặc thành "chưa về" dù code không đổi |
| p50 tăng quá N ms | Đơn giản | Seek: p50 rơi vào giữa hai nhóm, dao động tới 1,9 s; resume: p50 là 0, không thấy đuôi xấu đi |
| **Trung bình (chưa về = 8 s) tăng quá N ms** | Dùng mọi mẫu, thấy cả tỉ lệ người chậm lẫn mức chậm; dao động nhỏ nhất | Không phải số công bố, nên `compare` in cả p95 bên cạnh |

Chọn trung bình.

### Ngưỡng

Dao động giữa hai lần chạy cùng code: bốc lại ngẫu nhiên các lượt của baseline (bootstrap 20 000 lần, giữ nguyên từng
lượt), so 4 lượt "mới" với 8 lượt "cũ". Ngưỡng đặt từ mức 99,9% trở lên, ở policy dao động nhiều nhất.

| Loại | Dao động 99% | Dao động 99,9% | Ngưỡng tăng tối đa |
|---|---|---|---|
| seek | 696 | 895 | **900** |
| resume | 1 993 | 2 582 | **2 600** |
| late join | 34 | 44 | **150** |
| reconnect | 20 | 26 | **150** |
| seekSkew | 64 | 83 | **150** |
| resumeSkew | 233 | 309 | **350** |

Late join, reconnect, seekSkew được nới lên 150 ms vì bootstrap chỉ thấy dao động trong một buổi đo trên một máy. Ngưỡng
resume rộng nên chỉ bắt được khi resume tệ đi nhiều; giảm được nó thì phải tìm ra nguyên nhân của đuôi dài.

### Kiểm chứng

- **Không báo sai**: một lần chạy độc lập cùng code (4 lượt mỗi ô, `--parallel 2`, 48 lượt) qua mọi ngưỡng. Trung bình lệch
  nhiều nhất: seek +253 ms, resume +493 và −649 ms, resumeSkew +129 ms, late join và reconnect ≤ 24 ms. Cùng lần đó p95 của
  resume nhảy +2 213 ms và p95 của seek +959 ms dù code không đổi.
- **Có báo khi tệ đi**: tăng `JOIN_MIN_CLOCK_SAMPLES` 8 → 10 và `settleMs` 1 000 → 2 500 rồi chạy 4 lượt dưới Degrade then
  Skip, `compare` thoát mã 1 với đúng ba số: late join +557 ms, reconnect +573 ms, seek +3 503 ms. Chưa thử làm chậm resume.
- **`--parallel 2` không làm lệch thời gian hồi phục** so với baseline chạy tuần tự (chính là lần chạy trên), nhưng tốn thêm
  lượt chạy lại khi hai Room mở Chrome cùng lúc.


## So lại sau #47

2026-12-26, cùng máy, phòng toàn Direct Play từ server, 4 lượt mỗi ô. Seek, resume và Skew sau chúng nằm trong ngưỡng. `compare` báo late join và
reconnect tệ đi 299–340 ms ở cả ba policy (3,3 s so với 3,0 s). Chạy lại code cũ cùng lúc, trên cùng máy, mỗi bản 2 lượt late join, để tìm
chỗ tăng:

| Bản | Late join p50 |
|---|---|
| `f5545ca`, bản của baseline | 3 001 |
| `7ffe1ba`, ngay trước #47 | 3 229 |
| `d9a56ed`, #47 bước 3 | 3 264 |
| #47 bước 4 và 5 | 3 312 |

Khoảng 230 ms có từ #136–#140, #47 thêm khoảng 80 ms (dưới ngưỡng 150 ms). Phần tăng nằm ở 8 mẫu clock: mẫu đầu tới muộn hơn khoảng 0,1 s, và mỗi mẫu
cách nhau 290–300 ms thay vì 275 ms, vì `pingLoop` chỉ bắt đầu đếm 250 ms sau khi làm xong mọi việc của mẫu trước.

Đã sửa: nhịp tính từ lúc bắt đầu mẫu trước (`nextPingDelayMs`). Đo lại phòng toàn Direct Play, 2 lượt mỗi ô: late join p50 2 884–2 901 ms,
reconnect 2 859–2 866 ms ở cả ba policy; `compare` không còn báo gì.

**Cửa sổ sát lệnh Pause có thể báo Skew 200–670 ms dù không ai lệch.** `interpolatedSkewMs` giới hạn khoảng cách theo thời gian media, không theo thời gian
chiếu, nên nối frame cuối trước khi dừng với frame đầu sau 4 s dừng. Các giá trị lớn nhất của `pauseResume` trong baseline có cùng cỡ. Chưa sửa vì
coordinator dùng cùng thuật toán và số của baseline sẽ đổi theo.

## Chạy lại

```bash
scripts/lab.sh run --playback direct --scenarios seek,pauseResume,lateJoin,reconnect --repeat 4 --parallel 2 --out lab-results/moi
scripts/lab.sh compare lab-results/moi/summary.json      # so với baseline; thoát mã 1 khi tệ đi
```

Thay baseline: chạy `--repeat 8` (không `--parallel`), chép `summary.json` đè lên
`scripts/lab/recovery-baseline.json`, cập nhật bảng ở trên trong cùng PR và nói vì sao số đổi. Thêm một (Delivery Mode,
Source) mới vào app thì đo và thêm vào baseline tương tự.

## Tuỳ chọn đưa vào app

Không có: đây là số đo, không phải cơ chế. Thẻ pros/cons lấy dòng "Tốc độ seek / vào giữa chừng" từ
[`scenarios.md`](../scenarios.md).

## Giới hạn

- Headless, một máy, mạng loopback: dùng để so giữa các lần chạy, không phải số của người dùng thật
  ([lab.md](../lab.md), mục "Giới hạn"). Máy khác thì đo lại baseline trên máy đó; `compare` cảnh báo khi khác máy.
- Headless không mở thiết bị âm thanh thật, nên đồng hồ âm thanh riêng của từng máy không có trong số đo.
- Mạng yếu (`throttle`) và máy yếu (`slowViewer`) không có trong baseline hồi phục.

## Câu hỏi còn mở

- Vì sao một số Viewer mất 4–7 s mới về In sync sau resume và seek, khi đa số về ngay? Mặc định: giữ Drift Correction như
  hiện tại, vì Skew giữa các Viewer đã về dưới 100 ms trong nửa giây.

## Story tiếp theo

- [#47](https://github.com/vantai162/Beko/issues/47): thay đường phát Media File; so với baseline này trước khi merge, rồi
  thêm số của Remux và Transcode.
- [#11](https://github.com/vantai162/Beko/issues/11): đo thêm hồi phục của Viewer bị hạ chất lượng.
