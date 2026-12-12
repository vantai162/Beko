# Research: Ngân sách Skew chống spoil

Glossary: [`CONTEXT.md`](../../CONTEXT.md) · Ngày: 2026-12-12

Câu hỏi: Skew tối đa giữa các Viewer là bao nhiêu để phản ứng (hét, giật mình) của một Viewer **không đến tai Viewer
khác qua Discord/Meet/Teams trước khi họ tự thấy/nghe khoảnh khắc đó**?

Quy ước trong file:

- Mỗi khẳng định có nguồn `[Sx]` (danh sách URL ở cuối). Ưu tiên: bài peer-reviewed, chuẩn ITU/EBU, spec W3C, tài liệu
  hoặc mã nguồn chính thức của vendor.
- Nguồn **không** phải primary (lab đo độc lập, báo kỹ thuật) được đánh dấu *(không peer-review)* hoặc *(thứ cấp)*.
- Con số do file này **tự tính** từ các con số có nguồn được ghi rõ là *suy ra*. Không có con số nào khác ngoài hai loại
  trên. Chỗ nào thiếu dữ liệu ghi là **cần tự đo** (mục 7).
- Con số của một nghiên cứu là con số trong điều kiện của nghiên cứu đó (thiết bị, năm, mạng), không phải của Beko.

---

## TL;DR

1. **Công thức** (mục 5): không spoil khi
   `Skew_perc(A→B) ≤ R_min + V_min(A→B) − τ`, trong đó `Skew_perc` là Skew **tại giác quan** (đã cộng độ trễ màn
   hình/loa của từng Viewer, không chỉ Skew render frame), `R_min` là độ trễ phản ứng **có thể nghe thấy** nhanh nhất,
   `V_min` là mouth-to-ear nhanh nhất của app voice giữa hai người, `τ ≥ 0` là biên an toàn. Đây là bất đẳng thức một
   chiều: Viewer **đi trước** không thể bị spoil; chỉ Viewer **đi sau** bị.
2. **R (phản ứng)**: phản xạ startle đo bằng EMG bắt đầu sau ~43–74 ms [S1]; chuyển động đã chuẩn bị bị startle kích
   hoạt sớm còn ~104 ms (so với ~204 ms bình thường) [S1]; phát âm tự chủ nhanh nhất từng ghi nhận 120 ms, trung bình
   các lần nhanh nhất 185–195 ms với kích thích âm thanh [S6][S7]; phát âm theo tín hiệu hình 250–350 ms [S8].
   **Không tìm thấy** nghiên cứu đo thời điểm *âm thanh* của tiếng hét/thốt lên khi xem jump scare → cần tự đo.
3. **V (voice)**: **không có** số mouth-to-ear công bố cho Discord, Meet hay Teams. Mốc có nguồn: WebRTC trong Chrome
   trên LAN (ping < 2 ms) đo được trung bình 144 ms, thấp nhất 115 ms [S12] (Chrome 39, cũ); phần *mạng* một chiều của
   Meet ở Mỹ 40–70 ms, chưa tính buffer/giải mã [S13]; G.114: < 150 ms là "gần như trong suốt", không quá 400 ms
   cho quy hoạch mạng [S11]. Discord dùng thư viện WebRTC native [S15].
4. **Ca nguy hiểm nhất là rò âm qua loa ngoài**: nếu mic của A thu luôn tiếng phim (stinger) từ loa, thì `R = 0` và
   B có thể nghe *chính tiếng phim* của A trước khi tự thấy. Spec chỉ bắt buộc AEC khử âm thanh đến từ
   `RTCPeerConnection` ("remote-only"); khử *mọi* âm thanh của máy chỉ là SHOULD [S30]. App voice native là process
   khác với trình duyệt phát phim → **cần tự đo**.
5. **Độ trễ loa/tai nghe chênh nhau cỡ cả ngân sách**: lab đo độc lập ghi SBC thường 150–250 ms, aptX 50–150 ms,
   aptX Adaptive Low Latency 50–100 ms [S26] *(không peer-review)*. Con số này lớn ngang hoặc hơn `R_min + V_min`, nên
   Skew phải đo/bù **tại giác quan**, không chỉ tại thời điểm render frame. `AudioContext.outputLatency` có trên
   Chrome/Edge từ 102 [S22], trên Windows lấy từ `IAudioClock::GetPosition` [S23][S24]; độ chính xác với Bluetooth
   trên Windows **chưa được kiểm chứng**.
6. **Khoảng đề xuất (suy ra, chờ đo)**: mục tiêu thiết kế **Skew_perc ≤ 100 ms ở p99 cho mọi cặp Viewer**; trần lý
   thuyết với dữ liệu hiện có ~160–235 ms tùy giả định về R; dưới **~40 ms** thì siết thêm không còn lợi ích chống
   spoil qua phản ứng (vì riêng `R` đã ≥ ~43 ms [S1], kể cả khi `V = 0`). Chi tiết và giả định ở mục 6.

---

## 1. Độ trễ phản ứng của con người (R)

### 1.1 Jump scare là kích thích nghe + nhìn

Jump scare kết hợp thông tin hình và tiếng: một cú xuất hiện đột ngột đi kèm "acoustic stinger" to và chói [S9]. Vì
vậy kích thích sớm nhất đến A có thể là **tiếng** (nếu loa/tai nghe của A có độ trễ thấp) hoặc **hình**.

### 1.2 Phản xạ (reflex) — không chủ ý

| Đo cái gì | Giá trị | Điều kiện | Nguồn |
| --- | --- | --- | --- |
| Onset EMG cơ vòng mắt (orbicularis oculi, OOc) khi startle **không báo trước** | 42.7–63.1 ms | Tiếng 130 dB SPL tại 1 m, 5 người | [S1] |
| Onset EMG cơ ức đòn chũm (SCM) khi startle không báo trước | 49.7–74.0 ms | như trên | [S1] |
| OOc / SCM trong thử nghiệm có startle (task cổ tay) | 46.2 ± 8.5 ms / 58.7 ± 11.1 ms | như trên | [S1] |
| Thứ tự huy động cơ | SCM là cơ sớm nhất của phản xạ startle toàn thân; hoạt động OOc sớm thuộc về blink reflex thính giác | 12 người khỏe mạnh | [S2] |

Lưu ý quan trọng: đây là **onset EMG** (điện cơ), không phải **âm thanh**. Nháy mắt và co cơ cổ thường không phát ra
tiếng mà mic thu được. Không tìm được nguồn đo độ trễ của âm thanh (thở hắt, thốt lên) do phản xạ startle sinh ra.
Hướng dẫn phương pháp chuẩn cho đo startle blink EMG là [S3] (dùng nếu tự đo).

### 1.3 StartReact — phản ứng đã chuẩn bị bị startle "kích" sớm

- Khi người tham gia đã chuẩn bị phản ứng với tín hiệu "go" bằng hình, thời điểm bắt đầu chuyển động tay là
  203.6 ± 74.5 ms; khi kèm tiếng startle 130 dB còn 104.3 ± 17.6 ms [S1].
- Premotor reaction time < 70 ms thường gặp trong StartReact; hiệu ứng này cũng xuất hiện rõ với **lời nói** (âm tiết
  phụ âm–nguyên âm đã chuẩn bị) [S4]. Abstract không nêu số ms cho phần lời nói.
- Một bài opinion trích Stevenson et al. rằng onset phản ứng do startle kích là 75 ms, và *ước tính bằng cộng dồn*
  (không phải đo) độ trễ tối thiểu cho lời nói là 58–81 ms [S5] *(thứ cấp)*.

Áp dụng cho Beko: người xem phim kinh dị có thể ở trạng thái "chờ bị dọa" nhưng không chắc đã chuẩn bị sẵn một
tiếng hét theo nghĩa của thí nghiệm StartReact. Vì vậy nhóm số này là **cận dưới bi quan** cho tiếng hét, không phải
giá trị điển hình.

### 1.4 Phát âm tự chủ (voluntary vocal reaction)

| Đo cái gì | Giá trị | Kích thích | Nguồn |
| --- | --- | --- | --- |
| Vocal RT tối thiểu, trung bình giữa 30 người | 195 ms | Âm thanh hoặc xúc giác, đã luyện, có preparatory interval | [S6] |
| Vocal RT nhanh nhất từng ghi nhận | 120 ms | như trên | [S6] |
| Trung bình lần nhanh nhất của mỗi người (10 người) | 185 ms (khoảng 160–250 ms) | Abstract không nêu; abstract hội nghị cùng nhóm (JASA 1982, https://doi.org/10.1121/1.2019449) dùng tone 1 kHz | [S7] |
| Vocal RT kiểm chứng (không TMS) | 250–350 ms | Tín hiệu **hình** | [S8] |

Ghi chú: [S6] cũng thấy phản ứng bằng tay nhanh hơn có ý nghĩa so với phát âm; [S7] cho rằng giới hạn tốc độ phát âm
nằm chủ yếu ở việc kích hoạt hệ hô hấp chứ không phải thanh quản. Mọi số trên đo trong phòng thí nghiệm với người đã
được dặn "phản ứng nhanh nhất có thể" — tức là **nhanh hơn** người xem phim bình thường, nên dùng làm cận dưới là
hướng an toàn.

### 1.5 Ngưỡng nghe thứ tự hai âm thanh (dùng cho biên τ)

Hai âm ngắn cách nhau vài ms đã nghe thành hai tiếng, nhưng cần **15–20 ms** để người nghe nói đúng âm nào đến trước
[S10]. Suy ra: nếu tiếng phản ứng của A đến B sớm hơn stinger của chính B dưới ~15–20 ms thì B khó phân biệt thứ tự.
Đây là lý do có thể cho `τ` âm một chút; file này **không** dùng điều đó, giữ `τ ≥ 0` cho an toàn.

---

## 2. Độ trễ voice một chiều (V, mouth-to-ear)

### 2.1 ITU-T G.114

- Không nên vượt **400 ms** một chiều cho quy hoạch mạng nói chung [S11 §4].
- Delay mouth-to-ear **< 150 ms** thì "hầu hết ứng dụng, cả thoại lẫn phi thoại, có tương tác gần như trong suốt";
  một số ít ứng dụng có thể bị ảnh hưởng nhẹ dưới 150 ms [S11 §4]. Tác vụ tương tác cao có thể bị ảnh hưởng dưới
  100 ms [S11 §1].
- Codec trên IP: delay tối thiểu = 2 × frame + look-ahead, tối đa = 3 × frame + look-ahead [S11 A.2.3]. De-jitter
  buffer được giả định cộng thêm một nửa kích thước đỉnh của nó (ví dụ buffer cho 50 ms biến thiên → +25 ms trung
  bình) [S11 A.3].
- Phụ lục II: tính toán tham chiếu dùng **terminal tổng cộng 50 ms** (gói 10 ms) hoặc **80 ms** (gói 20 ms); tuyến nội
  vùng ≤ 5000 km dự kiến mouth-to-ear < 150 ms [S11 App. II]. Đây là giá trị *quy hoạch*, không phải đo app cụ thể.

### 2.2 Số đo có sẵn

| Hệ thống | Đo cái gì | Giá trị | Điều kiện | Nguồn |
| --- | --- | --- | --- | --- |
| WebRTC trong Chrome (voice only) | Mouth-to-ear, oscilloscope ở hai đầu âm thanh | TB 144.46 ms, SD 8.56 | LAN 100 Mbps, ping < 2 ms, Opus 20 ms, Chrome 39, Win 7 | [S12] |
| WebRTC (voice + video) | như trên | TB 155.43 ms, SD 22.4 | như trên | [S12] |
| WebRTC, Opus gói 20 ms | min / TB / max | 115 / 160.25 / 203 ms | như trên | [S12] |
| Jitter buffer WebRTC, gói 20 ms | `googJitterBufferMs` | thường 30–50 ms | như trên | [S12] |
| Google Meet (Mỹ) | Lag **mạng** một chiều (gói đầu tiên gửi ↔ nhận) | 40–70 ms | Không tính buffer/giải mã phía nhận | [S13] |
| Zoom / Webex (Mỹ) | như trên | 20–50 / 10–70 ms | như trên | [S13] |
| Microsoft Teams | **Mục tiêu** mạng (không phải đo) client → biên mạng Microsoft | one-way < 50 ms, jitter < 30 ms | Gồm Wi-Fi/LAN/ISP | [S14] |
| Discord | — | **Không có số công bố** | App desktop/mobile dùng media engine C++ trên thư viện WebRTC native; bản web dùng WebRTC của trình duyệt; SFU tự viết | [S15] |

Thông tin codec: Discord yêu cầu Opus, 2 kênh, 48 kHz [S16] (không nêu frame size). Opus hỗ trợ frame 2.5–60 ms,
algorithmic delay từ 5 ms đến 65.2 ms tùy cấu hình [S17].

Kết luận mục 2: con số tốt nhất có nguồn cho **toàn bộ** đường mouth-to-ear của một app WebRTC là ~115–160 ms trên LAN
[S12], nhưng đo năm 2014–2015 trên Chrome 39. Không được dùng như số của Discord/Meet/Teams hôm nay → **cần tự đo**
(mục 7, M1).

---

## 3. Ngưỡng cảm nhận lệch âm thanh/hình ảnh (trong một Viewer)

| Chuẩn | Ngưỡng | Ghi chú | Nguồn |
| --- | --- | --- | --- |
| ITU-R BT.1359-1 (1998) | Phát hiện được: +45 ms (tiếng sớm) đến −125 ms (tiếng muộn). Chấp nhận được: +90 / −185 ms. Tổng chuỗi không vượt +90 / −185 ms | Dấu dương = tiếng đi trước hình; tài liệu kiểm thử là người đọc tin | [S18] |
| EBU R37-2007 | Đầu ra phát sóng: tiếng trước hình ≤ 40 ms, tiếng sau hình ≤ 60 ms; mỗi công đoạn: sớm 5 ms đến muộn 15 ms | Ngưỡng nhận ra được bởi 50% người xem | [S19] |
| ATSC IS-191 (2003) | Tiếng không được sớm hơn hình quá 15 ms, không muộn quá 45 ms | Chỉ đọc được qua bài báo kỹ thuật, chưa đọc bản gốc | [S20] *(thứ cấp)* |

Liên quan đến Beko theo hai cách:

1. **Trong một Viewer**: tai nghe Bluetooth không được bù (150–250 ms với SBC theo [S26]) vượt ngưỡng phát hiện
   tiếng-muộn 125 ms và có thể vượt ngưỡng chấp nhận 185 ms của [S18]. Player có bù A/V hay không ảnh hưởng thẳng
   đến việc frame hiện lúc nào (mục 4).
2. **Giữa các Viewer, chỉ là phép so sánh**: các ngưỡng này đo lệch tiếng–hình của *cùng một nguồn*, không đo "nghe
   tiếng người khác phản ứng". Chúng **không** phải ngân sách Skew. Điều duy nhất có thể mượn: con người chịu được
   tiếng *đến muộn* hơn hình nhiều hơn tiếng *đến sớm* (−125 so với +45 ms) [S18], cùng chiều với tính bất đối xứng
   của bài toán spoil (nghe phản ứng sau khi thấy thì tự nhiên, nghe trước thì spoil).

---

## 4. Độ trễ thiết bị âm thanh đầu ra và API trình duyệt

### 4.1 Số liệu thiết bị

| Loại | Giá trị | Nguồn |
| --- | --- | --- |
| Bluetooth SBC (codec mặc định) | "thường 150–250 ms"; ví dụ Sony WF-1000XM4 259 ms, Logitech G PRO X 2 139 ms | [S26] *(không peer-review)* |
| aptX | "thường 50–150 ms" | [S26] |
| aptX Adaptive High Quality / Low Latency | 200–300 ms / 50–100 ms; ví dụ Focal Bathys 58 ms (aptX Adaptive LL) so với 283 ms (SBC) | [S26] |
| LE Audio (LC3) | Frame 10 ms hoặc 7.5 ms; **không** có số độ trễ đầu-cuối | [S29] |

Phương pháp của [S26]: trên PC với audio interface ASIO, ghi hai track từ cùng một file test, một qua tai nghe, một
bỏ qua, rồi so dạng sóng → đây là độ trễ **tương đối** do tai nghe thêm vào. Không tìm được bài peer-reviewed đo độ
trễ A2DP trên PC Windows. Không tìm được số đo độc lập cho loa/tai nghe có dây trên PC.

Windows 11 22H2 hỗ trợ sẵn A2DP 1.3.2, AVDTP 1.3, và các profile LE Audio (BAP, CAP, TMAP...) [S27]. AVDTP 1.3 là bản
có cơ chế **delay report** (tai nghe báo độ trễ của nó cho nguồn phát) — thấy rõ trong commit của Android "Uprev to
AVDTP 1.3 and Implement AVDTP delay reports" [S28]. Windows có dùng delay report để điều chỉnh vị trí phát mà WASAPI
báo hay không: **không tìm được tài liệu** → cần tự đo.

### 4.2 API trình duyệt (Chrome/Edge trên Windows)

| API | Ý nghĩa theo spec | Hỗ trợ | Nguồn |
| --- | --- | --- | --- |
| `AudioContext.outputLatency` | Ước lượng thời gian từ lúc UA yêu cầu hệ thống phát một buffer đến lúc thiết bị đầu ra xử lý mẫu đầu tiên; với loa/tai nghe là lúc âm thanh phát ra. Phụ thuộc nền tảng và phần cứng, có thể đổi khi đang chạy → nên đọc thường xuyên | Chrome 102, Edge 102, Firefox 70; Safari 18.4 | [S21][S22] |
| `AudioContext.baseLatency` | Chỉ là độ trễ xử lý từ `AudioDestinationNode` sang hệ thống âm thanh, **không** gồm độ trễ phần cứng | Chrome 58, Edge 79, Firefox 70, Safari 14.1 | [S21][S22] |
| `AudioContext.getOutputTimestamp()` | Cặp (`contextTime`, `performanceTime`): mẫu đang được thiết bị phát và thời điểm tương ứng theo `performance.now()` | Chrome 57, Edge 79, Firefox 70, Safari 14.1 | [S21][S22] |
| `requestVideoFrameCallback` | `expectedDisplayTime`: lúc UA dự kiến frame hiện lên; `mediaTime`: PTS của frame | — | [S31] |

Cách Chrome trên Windows có con số độ trễ: `audio_low_latency_output_win.cc` lấy `IAudioClock::GetPosition`, tính số
frame đã "phát ra loa" rồi lấy (frame đã ghi − frame đã phát) làm delay [S23]. Microsoft định nghĩa device position
là vị trí của mẫu "đang phát qua loa" [S24]. Vậy con số đúng đến đâu với Bluetooth phụ thuộc driver có tính độ trễ
radio/codec vào position hay không — mã nguồn Chromium không nói [S23]. Intent to Ship cũng ghi tính năng này không
kiểm thử tự động được vì "không chạy đúng khi không có thiết bị âm thanh thật" [S25]. web.dev mô tả đúng cách dùng mà
Beko cần: dùng `outputLatency` ước lượng lúc một mẫu âm thanh đến tai rồi vẽ frame video khớp với nó [S22].

Hệ quả cho Skew: hai Viewer render cùng frame cùng lúc vẫn có thể *cảm nhận* lệch nhau cả trăm ms nếu một người dùng
tai nghe Bluetooth và player không bù. Và nếu player **có** bù (trễ hình cho khớp tiếng) thì frame của người đó hiện
muộn hơn, tức là Skew render tăng. Cả hai trường hợp đều phải đo ở giác quan (mục 7, M2).

---

## 5. Công thức ngân sách Skew

### 5.1 Ký hiệu

- `t_X`: thời điểm (đồng hồ chung) Viewer X render frame chứa khoảnh khắc scare. Skew theo glossary: `S = t_B − t_A`.
- `p_X`: độ trễ từ lúc render đến lúc X **cảm nhận** được kích thích sớm nhất =
  `min(độ trễ màn hình của X, độ trễ tiếng phim từ lúc render đến tai X)`.
- `E_X = t_X + p_X`: lúc X cảm nhận khoảnh khắc đó. `Skew_perc = E_B − E_A = S + (p_B − p_A)`.
- `R`: từ lúc A cảm nhận kích thích đến lúc phản ứng **bắt đầu có âm thanh** đủ để mic thu.
- `V(A→B)`: mouth-to-ear của app voice từ A đến B (gồm mic và xử lý của A, mã hóa, mạng, SFU, jitter buffer, giải mã,
  và **thiết bị đầu ra của B**).
- `τ`: biên an toàn.

### 5.2 Điều kiện không spoil

B nghe phản ứng của A lúc `H_B = E_A + R + V(A→B)`. Không spoil khi `H_B ≥ E_B + τ`, tức:

```
Skew_perc(A→B) = S + (p_B − p_A)  ≤  R + V(A→B) − τ
```

Để đúng với **mọi** jump scare và mọi cặp Viewer, dùng giá trị xấu nhất:

```
max over (A,B) [ S + p_B − p_A ]  ≤  R_min + min over (A,B) V(A→B) − τ
```

Nhận xét:

1. **Một chiều.** Chỉ Viewer đi sau (S > 0) bị spoil. Viewer đi trước nghe phản ứng của người khác *sau* khi tự thấy,
   giống như ngồi cùng phòng. Nên Sync Policy có thể ưu tiên kéo Viewer đi sau lên, còn lệch về phía trước chỉ là vấn
   đề trải nghiệm chung, không phải spoil.
2. **`p_X` khác nhau giữa các Viewer có thể ăn hết ngân sách.** Ví dụ: A dùng tai nghe có dây, B dùng Bluetooth SBC
   không được bù → nếu B chỉ cảm nhận qua tiếng thì `p_B − p_A` có thể ~150–250 ms [S26]. Nếu B nhìn thấy trước khi
   nghe thì `p_B` là độ trễ màn hình, và phản ứng theo hình chậm hơn (250–350 ms [S8]).
3. **Tai nghe của B nằm trong cả `V` và `p_B`.** Nếu B nghe cả voice lẫn phim qua cùng một tai nghe Bluetooth không bù,
   độ trễ đó cộng vào cả hai vế và triệt tiêu khi B cảm nhận qua tiếng. Không triệt tiêu khi B cảm nhận qua hình, hoặc
   khi voice và phim đi qua hai thiết bị khác nhau.
4. **Ca rò âm (loa ngoài, AEC không khử tiếng phim):** mic của A thu luôn stinger, nên `R = 0` với nghĩa "tiếng phim
   phát từ phòng A". Điều kiện thành `Skew_perc ≤ V_min − τ`. Đây là ràng buộc chặt nhất và chưa có dữ liệu (mục 7, M4).
5. **Delivery Mode không đổi công thức.** Client Playback hay Server Stream chỉ đổi cách đạt `S` nhỏ; ngân sách nằm ở
   Synchronized Playout và thiết bị của từng Viewer.

---

## 6. Khoảng giá trị đề xuất

Tất cả số trong bảng là *suy ra* bằng cách cộng các số có nguồn ở mục 1–2, với `τ = 0` và `p_B − p_A = 0` (tức là giả
định đã đo và bù được độ trễ thiết bị). Nếu chưa bù được thì phải trừ thêm chênh lệch `p` thực tế.

| Kịch bản | R_min | V_min | Trần `Skew_perc` (suy ra) |
| --- | --- | --- | --- |
| Hét/thốt lên tự chủ, người nhanh nhất | 120 ms (vocal RT nhanh nhất ghi nhận) [S6] | 115 ms (WebRTC LAN, lần nhanh nhất) [S12] | 235 ms |
| Như trên nhưng V theo tham chiếu quy hoạch G.114 | 120 ms [S6] | 50 ms (chỉ terminal, mạng = 0) [S11 App. II] | 170 ms |
| Âm thanh do phản xạ/startle (nếu có) | ~43 ms (onset EMG OOc sớm nhất, chưa phải âm thanh) [S1] | 115 ms [S12] | ~158 ms |
| Rò âm qua loa, AEC không khử | 0 | 115 ms [S12] / 50 ms [S11] | 115 ms / 50 ms |

Đề xuất (suy ra, phải xác nhận bằng đo ở mục 7):

- **Mục tiêu thiết kế: `Skew_perc ≤ 100 ms` ở p99, cho mọi cặp Viewer.** Thấp hơn mọi kịch bản không rò âm ở trên
  với biên ≥ 58 ms, và thấp hơn ca rò âm khi V = 115 ms. Nếu đo thật cho `V_min` thấp hơn, phải hạ mục tiêu theo.
- **Cận dưới hữu ích: ~40 ms.** Siết Skew dưới mức này không thêm lợi ích chống spoil *qua phản ứng*, vì riêng `R`
  của phản xạ nhanh nhất đã ~43 ms [S1] kể cả khi `V = 0`. (Ca rò âm không bị giới hạn này; nó phải xử lý bằng AEC/tai
  nghe, không bằng Skew.)
- **Không nên** dùng 150 ms của G.114 làm ngân sách Skew. Đó là ngưỡng chất lượng hội thoại [S11], không liên quan
  đến spoil.
- Ngân sách là cho **Skew tại giác quan**. Một Viewer dùng tai nghe Bluetooth không bù có thể vượt 100 ms trong khi
  Skew render bằng 0. Beko nên đọc `outputLatency` (và có thể hỏi Viewer loại thiết bị), rồi bù hoặc ít nhất cảnh báo.

### Những gì còn chưa chắc

- **R thật trong phòng khách**: không có nghiên cứu đo âm thanh của tiếng hét khi xem jump scare. Số phòng thí
  nghiệm ở 1.2–1.4 là từ người đã được dặn phản ứng nhanh, kích thích chuẩn, không phải phim.
- **Phản xạ startle có phát ra âm thanh mic thu được hay không** (thở hắt, va chạm ghế): không có nguồn.
- **V của Discord/Meet/Teams hiện nay**: không có số mouth-to-ear công bố; số WebRTC tốt nhất có nguồn là năm
  2014–2015 [S12]. Phần mạng của Meet [S13] bỏ qua buffer và giải mã.
- **AEC có khử tiếng phim không**: spec cho phép UA chỉ khử âm thanh WebRTC từ xa [S30]; app voice native là process
  riêng. Chưa có dữ liệu.
- **Độ chính xác `outputLatency` với Bluetooth trên Windows**: chuỗi tính toán đi qua driver [S23][S24]; Windows có
  AVDTP 1.3 [S27] nhưng không rõ có dùng delay report để chỉnh position hay không.
- **IS-191**: chỉ đọc được qua nguồn thứ cấp [S20].
- **Độ trễ màn hình** (input lag, compositor) của từng Viewer: không tìm số liệu; ảnh hưởng `p_X`.

---

## 7. Cần tự đo (và cách đo)

Mọi phép đo dưới đây nên dùng chung đồng hồ (một audio interface ghi nhiều kênh, hoặc một camera quay nhiều thiết bị)
để không phụ thuộc vào đồng bộ đồng hồ giữa các máy. Video test có thể dùng clip QR/đồng hồ in vào từng frame mà repo
đã có trong `tools/`.

| ID | Đo gì | Cách đo đề xuất | Kết quả cần |
| --- | --- | --- | --- |
| M1 | `V`: mouth-to-ear của Discord (app desktop và bản web), Meet (Chrome/Edge), Teams (desktop) | Hai PC. Phát click/chirp vào mic của A (loa nhỏ sát mic, hoặc cắm thẳng vào line-in); ghi đồng thời tín hiệu nguồn và đầu ra tai nghe của B trên **cùng một** audio interface 2 kênh; cross-correlate để lấy độ trễ. Giống phương pháp oscilloscope ở hai đầu của [S12]. ≥ 100 mẫu mỗi app; lặp lại trên LAN và giữa nhà của các Viewer thật | min, p5, median theo app và theo cặp Viewer → `V_min` |
| M2 | `p_X`: độ trễ tiếng (và hình) của từng thiết bị Viewer, và độ đúng của `outputLatency` | Trang test phát flash trắng + click cùng một frame; mic đặt sát tai nghe/loa và photodiode (hoặc camera 240 fps) trên màn hình, ghi chung một interface. So độ trễ đo được với `outputLatency`, `getOutputTimestamp()`, `expectedDisplayTime` mà trang log ra. Làm với: có dây, Bluetooth SBC/AAC, LE Audio nếu có, loa laptop | Bảng độ trễ thực theo thiết bị; sai số của `outputLatency` trên Chrome/Edge Windows |
| M3 | `R`: độ trễ âm thanh phản ứng thật | Với sự đồng ý của nhóm bạn: chiếu các clip jump scare đã biết thời điểm stinger (đánh dấu qua QR/timecode), ghi mic từng người; đánh dấu onset âm thanh của phản ứng so với lúc stinger đến tai (đã trừ `p_X` từ M2) | Phân bố R (min, p5, median); tỷ lệ scare có phản ứng nghe thấy |
| M4 | Rò âm qua loa + AEC | Viewer A dùng loa ngoài, phim có chèn một chirp đã biết; đo ở đầu ra của B (như M1) xem chirp còn bao nhiêu dB sau AEC của từng app voice | Có/không rò, mức suy giảm; quyết định có cần khuyến cáo "dùng tai nghe" hay không |
| M5 | Kiểm chứng ngân sách end-to-end | Cố ý đặt Skew = 0, 50, 100, 150, 200 ms giữa hai Viewer; người đi sau báo có nghe phản ứng "trước" không (hoặc đo tự động: thời điểm tiếng của A đến tai B so với flash của B) | Ngưỡng thực nghiệm cho nhóm, so với mục tiêu 100 ms |

Khi có M1–M3, thay số vào công thức 5.2 với `p` từ M2 và đặt `τ` theo độ phân tán đo được (ví dụ p5 của `R + V`
thay cho giá trị nhỏ nhất).

---

## Nguồn

- [S1] Valls-Solé J, Rothwell JC, Goulart F, Cossu G, Muñoz E. *Patterned ballistic movements triggered by a startle in
  healthy humans.* J Physiol 1999;516(Pt 3):931–938. https://pmc.ncbi.nlm.nih.gov/articles/PMC2269293/
- [S2] Brown P, Rothwell JC, Thompson PD, Britton TC, Day BL, Marsden CD. *New observations on the normal auditory
  startle reflex in man.* Brain 1991;114:1891–1902. https://doi.org/10.1093/brain/114.4.1891 (abstract:
  https://europepmc.org/article/MED/1884184)
- [S3] Blumenthal TD et al. *Committee report: Guidelines for human startle eyeblink electromyographic studies.*
  Psychophysiology 2005;42(1):1–15. https://doi.org/10.1111/j.1469-8986.2005.00271.x
- [S4] Stevenson AJ et al. *Cortical involvement in the StartReact effect.* Neuroscience 2014;269:21–34.
  https://doi.org/10.1016/j.neuroscience.2014.03.041 (abstract: https://europepmc.org/article/MED/24680855)
- [S5] Chiu C, Gick B. *Startling speech: eliciting prepared speech using startling auditory stimulus.* Front Psychol
  2014;5:1082 (opinion, thứ cấp). https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2014.01082/full
- [S6] Izdebski K, Shipp T. *Minimal reaction times for phonatory initiation.* J Speech Hear Res 1978;21(4):638.
  https://doi.org/10.1044/jshr.2104.638
- [S7] Shipp T, Izdebski K, Morrissey P. *Physiologic stages of vocal reaction time.* J Speech Hear Res
  1984;27(2):173. https://doi.org/10.1044/jshr.2702.173
- [S8] Terao Y et al. *Hemispheric lateralization in the cortical motor preparation for human vocalization.* J Neurosci
  2001;21(5):1600–1609. https://doi.org/10.1523/JNEUROSCI.21-05-01600.2001 (abstract:
  https://europepmc.org/article/MED/11222650)
- [S9] Acosta EAM, Sears DRW. *(Re)Considering the jump scare in four elements.* Front Psychol 2026;16:1569394.
  https://doi.org/10.3389/fpsyg.2025.1569394
- [S10] Hirsh IJ. *Auditory perception of temporal order.* J Acoust Soc Am 1959;31(6). https://doi.org/10.1121/1.1907782
- [S11] ITU-T Recommendation G.114 (05/2003), *One-way transmission time.* https://www.itu.int/rec/T-REC-G.114-200305-I
  (bản đã đọc: https://www.cs.columbia.edu/~andreaf/new/documents/other/T-REC-G.114-200305.pdf)
- [S12] Komperda O, Melvin H, Pocta P. *A black box analysis of WebRTC mouth-to-ear delays.* Communications – Scientific
  Letters of the University of Zilina 2016;18(1):11–16. https://doi.org/10.26552/com.C.2016.1.11-16
- [S13] Chang H, Varvello M, Hao F, Mukherjee S. *Can you see me now? A measurement study of Zoom, Webex, and Meet.*
  ACM IMC 2021. https://arxiv.org/abs/2109.13113
- [S14] Microsoft Learn, *Understand Teams network requirements.*
  https://learn.microsoft.com/en-us/training/modules/plan-optimize-network-performance-for-teams-phone-system/2-understand-teams-network-requirements
- [S15] Discord Engineering, *How Discord handles two and half million concurrent voice users using WebRTC.*
  https://discord.com/blog/how-discord-handles-two-and-half-million-concurrent-voice-users-using-webrtc
- [S16] Discord Developer Docs, *Voice Connections.* https://docs.discord.com/developers/topics/voice-connections
- [S17] IETF RFC 6716, *Definition of the Opus Audio Codec.* https://www.rfc-editor.org/rfc/rfc6716
- [S18] ITU-R Recommendation BT.1359-1 (1998), *Relative timing of sound and vision for broadcasting.*
  https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1359-1-199811-I!!PDF-E.pdf
- [S19] EBU Technical Recommendation R37-2007, *The relative timing of the sound and vision components of a television
  signal.* https://tech.ebu.ch/files/live/sites/tech/files/shared/r/r037.pdf
- [S20] TV Technology, *ATSC Recommends AV Sync Rules* (thứ cấp, tóm tắt ATSC IS-191).
  https://tvtechnology.com/opinions/atsc-recommends-av-sync-rules
- [S21] W3C, *Web Audio API 1.1* (Working Draft, 22 Sep 2026): `baseLatency`, `outputLatency`, `getOutputTimestamp()`.
  https://www.w3.org/TR/webaudio-1.1/
- [S22] MDN browser-compat-data 5.6.0 (`api.AudioContext.*`), https://unpkg.com/@mdn/browser-compat-data@5.6.0/data.json ;
  MDN `outputLatency`, https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency ; web.dev,
  *Synchronize audio and video playback on the web* (Safari 18.4, cách dùng), https://web.dev/articles/audio-output-latency
- [S23] Chromium, `media/audio/win/audio_low_latency_output_win.cc`.
  https://chromium.googlesource.com/chromium/src/media/+/master/audio/win/audio_low_latency_output_win.cc
- [S24] Microsoft Learn, *IAudioClock::GetPosition.*
  https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock-getposition
- [S25] blink-dev, *Intent to Ship: AudioContext.outputLatency.*
  https://groups.google.com/a/chromium.org/g/blink-dev/c/dTQniJNVVMY
- [S26] RTINGS.com, *Bluetooth Connectivity Score and Tests* (lab đo độc lập, không peer-review).
  https://www.rtings.com/headphones/tests/connectivity/bluetooth-connection
- [S27] Microsoft Learn, *Bluetooth Version and Profile Support – Windows 11.*
  https://learn.microsoft.com/en-us/windows-hardware/drivers/bluetooth/general-bluetooth-support-in-windows
- [S28] Android Open Source Project, commit *Uprev to AVDTP 1.3 and Implement AVDTP delay reports.*
  https://android.googlesource.com/platform/packages/modules/Bluetooth/+/82fc8edc52%5E%21/
- [S29] Bluetooth SIG blog, *A Technical Overview of LC3* (2020). https://www.bluetooth.com/blog/a-technical-overview-of-lc3/
- [S30] W3C, *Media Capture and Streams* (Editor's Draft), `EchoCancellationModeEnum` ("all", "remote-only").
  https://w3c.github.io/mediacapture-main/
- [S31] WICG, *HTMLVideoElement.requestVideoFrameCallback()*. https://wicg.github.io/video-rvfc/
