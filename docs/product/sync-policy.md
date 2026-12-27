# Sync Policy và cài đặt Room

> Đã chốt với domain expert ngày 2026-12-12. Phần **Quyết định nghiệp vụ** là ràng buộc; phần **Gợi ý cho team** là điểm xuất phát, đổi được nếu có lý do. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

Tài liệu này chia hai phần như [quality](quality.md). **Quyết định nghiệp vụ** là bắt buộc, chuyển thành acceptance criteria. **Gợi ý cho team** (câu chữ, tên nút, chip, breadcrumb, con số mặc định là lựa chọn UX) là điểm xuất phát; team Web Client và coordinator được đổi nếu có lý do, miễn không phá quyết định nghiệp vụ.

## Quyết định nghiệp vụ

**Danh mục và ranh giới**

1. Drift Correction tách khỏi Sync Policy. Mỗi Viewer ở một trong ba vùng: *In sync* (trong dead zone), *Correcting* (Drift Correction đang kéo về), *Lagging* (stall, hoặc Skew vẫn vượt ngưỡng sau khi đã sửa). Drift Correction luôn bật ở mọi policy trừ Free; Sync Policy chỉ can thiệp ở vùng Lagging. Ngưỡng từng vùng là named constant lấy từ issue nghiên cứu và số đo, không đặt tay.
2. Giữ đúng 3 policy: Wait for All, Degrade then Skip, Free. Lag tạm thời (stall, vừa seek) hợp với chờ; lag mãn tính (máy/mạng không kham nổi) hợp với hạ chất lượng. Hai loại được gộp bằng cách: **Wait for All luôn có timeout**, hết hạn thì riêng Viewer đó rơi về Degrade then Skip. Không có "Skip only": Degrade then Skip khi không còn mức thấp hơn chính là Skip.
3. Free chọn được (nguyên tắc bày hết lựa chọn) nhưng nằm ở phần nâng cao và được ghi rõ là không chống spoil, dùng để đo đối chứng. Free tắt cả Drift Correction và là nhóm đối chứng trong báo cáo.
4. Wait for All với Source live chỉ có khi Playout Priority = Synchronized. Độ trễ cả phòng cộng dồn bằng thời gian đã chờ và không tự đưa về; Host đưa được cả phòng về gần live (cả phòng nhảy cóc). Ở Interactive, Wait for All bị khoá (chờ làm đơ màn hình người đang thao tác) và UI ghi lý do.
5. Mặc định theo cặp (Delivery Mode, Source): Media File và External URL → Wait for All; Source live → Degrade then Skip. Host đổi policy lúc tạo Room và giữa chừng. Đổi giữa chừng áp dụng ngay: đợt chờ đang diễn ra kết thúc, người đang lag chuyển policy, cả phòng được báo.

**Wait for All**

6. Timeout tính cho cả đợt chờ; người stall liên tục không đẩy lùi được deadline (bê từ Jellyfin). Host chỉnh được timeout.
7. Viewer đã bị timeout ở lại Degrade then Skip tới khi phát ổn định ở chất lượng đầy đủ; trong lúc đó phòng không chờ họ nữa (tránh phòng giật liên tục vì một máy yếu). Viewer lag lặp lại trong vòng 20 s kể từ khi đợt chờ trước của chính họ kết thúc cũng rơi thẳng về Degrade then Skip thay vì mở đợt chờ mới (bằng cửa sổ đếm đợt Lagging trong `sync-zones.md`).
8. Bỏ chờ (ép chạy): Host Only → chỉ Host; Everyone → ai cũng được. Tự rút khỏi đợt chờ: mọi Viewer, cho chính mình, ở mọi chế độ Playback Control.

**Degrade then Skip**

9. Hạ chất lượng dần; ở mức thấp nhất mà vẫn vượt ngưỡng thì nhảy tới vị trí phòng (lỡ một đoạn nhưng không bị spoil). Lên lại tự động sau khi ổn định đủ lâu, có hysteresis. Ngưỡng là named constant từ issue nghiên cứu. Các mức chất lượng thuộc [quality](quality.md).

**Tình huống biên (mọi policy)**

10. Late join không bao giờ pause cả phòng. Viewer mới ở trạng thái **Joining**: nạp trước mà không hiện, nhập vào tại một mốc hẹn giờ từ vị trí ngoại suy; chỉ họ thấy loading có ghi chú từng giai đoạn. Phải đúng cả khi Room đang pause (lỗi ngoại suy của Jellyfin).
11. **Away** phát hiện bằng tab bị ẩn, không bằng mất focus (người dùng 2 màn hình đang nhìn Beko không bị ảnh hưởng). Picture-in-Picture luôn được miễn.
12. Phòng không bao giờ chờ Viewer Away.
13. Away mặc định: âm thanh giữ nguyên; hình xuống mức thấp nhất mà Delivery Mode hỗ trợ (Server Stream: layer và fps thấp nhất; Client Playback: để trình duyệt tự xử lý, không ép transcode). Viewer có setting khi ẩn tab: chỉ âm thanh / thấp / giữ nguyên.
14. Khi quay lại tab: hình hiện lại kèm ghi chú giai đoạn; không tính là Lagging Viewer vì âm thanh vẫn đúng vị trí. Viewer được nhắc **mỗi lần quay lại** rằng hình đã bị giảm, kèm cách tắt tính năng hoặc không nhắc nữa. Không dùng thông báo của hệ điều hành.
15. Pause khi có người lag: phòng dừng tại vị trí P; Lagging Viewer đi sau phát tiếp tới P rồi dừng, không nhảy, không bỏ sót. Seek: mọi người cùng nhảy, xoá trạng thái Lagging, chỉ tính thời gian hồi phục.
16. Reconnect: danh tính bằng token lưu trong trình duyệt. Lúc mất mạng tính như stall (Wait for All chờ trong cùng timeout; policy khác không chờ). Vào lại giữ tên và vai trò, đi qua Joining, không tính là người mới.
17. Host thoát: phòng vẫn phát. Sau một khoảng grace, quyền Host tự chuyển cho Viewer ở trong Room lâu nhất, cả phòng được báo; Host quay lại trong grace thì giữ quyền. Grace hết lúc phòng trống, hoặc server restart, thì chưa ai nhận quyền: Viewer vào lại trước mở một đợt grace mới, Host không về kịp mới chuyển. Host chuyển quyền thủ công được; người có admin password luôn lấy lại được quyền Host.

**Hiển thị**

18. Mỗi Viewer có trạng thái In sync / Correcting / Lagging / Joining / Away, và **cả phòng thấy trạng thái của mọi người** (nhóm bạn, không cần giấu).
19. Khi phòng đang chờ: cả phòng biết đang chờ ai, vì sao, còn bao lâu; người có quyền thấy cách bỏ chờ; Lagging Viewer biết cả phòng đang chờ mình và có cách tự rút.

**Break Request** (đề xuất của domain expert)

20. Viewer báo trước là cần nghỉ (như raise hand của Teams). Break Request **không tự dừng gì**: cả phòng được báo; người giữ Playback Control dừng ở đoạn lắng.
21. Người khác tỏ ý sẵn sàng chờ: đây là **tín hiệu, không phải công tắc** (không phá định nghĩa Everyone).
22. Phòng giữ pause tới khi người nghỉ báo đã quay lại, rồi chạy lại bằng lệnh hẹn giờ có đếm ngược; người giữ Playback Control chạy sớm hoặc huỷ được.
23. Không ai dừng mà người đó phải đi: họ chuyển sang như Away (phòng không chờ). Quay lại thì nhập vào vị trí phòng và được báo đã lỡ bao lâu; **không** cho xem lại riêng (Beko là xem cùng nhau).

**Thời gian hồi phục** ([skew-targets](skew-targets.md) giao)

24. Metric: từ lúc lệnh phát ra tới lúc mọi Viewer (hoặc riêng người vừa vào/reconnect) về vùng In sync; đo cho từng (Delivery Mode, Source, Sync Policy) sau seek, resume, late join, reconnect. **Chưa đặt con số**: lấy từ lần đo đầu trên prototype rồi dùng làm mốc chống regression.

## Gợi ý cho team (không khoá)

- **Timeout Wait for All** mặc định 15 s; ghi trong docs là lựa chọn UX, không phải số đo. Grace khi Host thoát cũng là lựa chọn UX.
- **Free** nằm ở mục Advanced của cài đặt Room, nhãn "không chống spoil, dùng để đo đối chứng".
- **Về gần live**: một nút của Host.
- **Chip trạng thái** cho mỗi Viewer (In sync / Correcting / Lagging / Joining / Away); bố cục do Web Client.
- **Màn chờ**: cả phòng thấy "Đang chờ X (đang tải), còn N s" kèm nút ép chạy cho người có quyền; Lagging Viewer thấy "Cả phòng đang chờ bạn" kèm nút "Đừng chờ tôi".
- **Đổi policy giữa chừng**: toast cho cả phòng.
- **Away**: dò bằng `visibilitychange`; breadcrumb mỗi lần quay lại, không tự biến mất: "Lúc bạn ở tab khác, hình đã được giảm chất lượng · [Tắt tính năng này] [Cài đặt] [Đừng nhắc lại]".
- **Break Request**: nút như raise hand; phiếu "👍 dừng ở đoạn lắng"; "Tôi quay lại rồi" → đếm ngược 3-2-1; "Đi luôn"; khi quay lại báo "bạn đã lỡ 2:31".

## Việc nghiên cứu phát sinh (đã chuyển vào [research-issues](../process/research-issues.md))

- Hành vi tab ẩn trên Chrome/Edge hiện tại: cửa sổ bị che kín có tính là ẩn (native occlusion) không; có tự tắt video track/pause không; WebRTC `<video>` có render khi ẩn không; thời gian hiện hình lại khi quay về, theo từng Delivery Mode.
- Ngưỡng ba vùng In sync / Correcting / Lagging và ngưỡng hạ/lên chất lượng, nhảy của Degrade then Skip (gộp với "11 điểm cần đo").
- Đo thời gian hồi phục theo metric trên.

## Câu hỏi ban đầu

Chốt danh mục Sync Policy (hiện có Wait for All, Degrade then Skip, Free) và hành vi cụ thể của từng cái:

- Thiếu policy nào không (domain expert muốn được challenge, không coi lời mình là source of truth)?
- Ngưỡng nào Host chỉnh được lúc tạo Room và giữa chừng; giá trị mặc định.
- Các tình huống biên: late join, tab bị ẩn, Wait for All bị kẹt vì một người mạng quá tệ (timeout rồi chuyển policy?), reconnect, Host thoát, lệnh pause/seek khi có người đang lag.
- Viewer thấy gì khi mình là Lagging Viewer; cả phòng thấy gì.
