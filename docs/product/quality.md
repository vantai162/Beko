# Mô hình chất lượng và Viewer Settings

> Đã chốt với domain expert ngày 2026-12-12. Phần **Quyết định nghiệp vụ** là ràng buộc; phần **Gợi ý cho team** là điểm xuất phát, đổi được nếu có lý do. Thuật ngữ: [`CONTEXT.md`](../../CONTEXT.md).

Tài liệu này chia hai phần. **Quyết định nghiệp vụ** là bắt buộc, chuyển thành acceptance criteria. **Gợi ý cho team** là những câu domain expert đã trả lời ở mức chi tiết (bố cục, câu chữ, cơ chế): giữ lại làm điểm xuất phát, team (Web Client, media server, coordinator) được đổi nếu có lý do, miễn không phá quyết định nghiệp vụ.

## Quyết định nghiệp vụ

**Ai chọn**

1. Mỗi Viewer tự chọn chất lượng, âm thanh, track, phụ đề cho mình (Viewer Settings), trong Quality Ceiling hai tầng: instance (admin password) và Room (Host); Room không vượt instance.
2. Host không bao giờ ép Viewer lên hay xuống. Lý do: server tự host ở nhà Host, upload và GPU là tài nguyên chung; Host quản tài nguyên, Viewer quản trải nghiệm.
3. Room hỗn hợp: mỗi Viewer nhận Variant tốt nhất của riêng họ, không dùng mẫu số chung.

**Variant và cách gọi tên**

4. Variant suy ra từ file gốc (Original + các mức thấp hơn gốc), không theo ladder cố định, không upscale; Host bỏ bớt mức được.
5. Không dùng nhãn trừu tượng ("Cao/Thấp"): mọi lựa chọn được gọi bằng thông số thật của nó.
6. Có tạo trước Variant hay không là lựa chọn của Host/admin; hệ quả của lựa chọn phải được nói ra (không tạo trước + server không có GPU → Viewer yếu bị Skip thay vì được hạ chất lượng).

**Mặc định và Auto**

7. Mặc định luôn là chất lượng tốt nhất máy đó xem được. Auto tính cả 4 giới hạn: codec (theo từng Viewer, từng track), hiệu năng giải mã, mạng, thiết bị hiển thị.
8. Auto chỉ chủ động hạ khi việc hạ không làm mất gì người đó thấy hoặc nghe được (ví dụ fps cao hơn tần số quét màn hình). Âm thanh không tự downmix. Original là lựa chọn tường minh: luôn cố giữ nguyên.
9. Auto luôn cho biết nó đang phát gì.

**Tuỳ chọn máy không làm được**

10. Hiện, khoá, kèm lý do cụ thể; không ẩn. Khả năng phát dò theo từng Viewer và từng track, không theo tên trình duyệt.

**Lời hứa chất lượng gốc**

11. Beko cố giữ nguyên bản gốc, kể cả fps. Khi không giữ được, Beko luôn nói rõ cái gì bị đổi và vì sao. Không hứa "luôn 4K HDR".
12. Fps "gốc" là fps thật của nội dung, không phải con số file tự khai (VFR, telecine, container khai sai): Media Analysis phát hiện và báo cho Host.
13. Host được báo trước những gì sẽ nặng: lúc thêm file (Media Analysis) và trong Room trước khi phát (dò theo từng Viewer đang có mặt).

**Âm thanh**

14. Âm thanh là lựa chọn riêng, tách khỏi hình, đặt ngang hàng với lựa chọn chất lượng (điểm khác biệt với Discord).
15. Client Playback: giữ Original khi máy phát được; không được thì ưu tiên bản không mất chất lượng (FLAC nhiều kênh) khi upload server cho phép, nếu không thì bản nén nhiều kênh.
16. Server Stream: chỉ stereo (2–3 mức Opus, con số chốt sau khi đo). Surround cho Server Stream → phần chưa chốt.

**Degrade then Skip**

17. Thứ tự hạ: độ phân giải → fps → âm thanh (chỉ Server Stream) → Skip.
18. Tắt hình ("chỉ âm thanh") không bao giờ tự động; chỉ khi Viewer tự chọn.
19. Mỗi Viewer quyết được có cho tạm hạ khi lag hay không (mặc định cho); không cho thì bị Skip thay vì hạ.
20. Lựa chọn đã lưu của Viewer không bao giờ bị ghi đè: hết lag thì về đúng mức đã chọn. Máy đuối nhưng không lag: Auto được tự hạ; Viewer đã chọn cố định thì chỉ được đề xuất, không tự đổi.
21. Khi bị hạ, Viewer đó được biết là đang bị hạ và vì sao (mạng / máy / server quá tải). Server quá tải thì báo cả Host. Cả phòng xem được chất lượng của nhau (nhóm bạn, không cần giấu).
22. External URL: chất lượng do bên thứ ba quyết; Degrade then Skip chỉ còn Skip.

**Away**

23. Setting của Viewer khi ẩn tab: chỉ âm thanh / mức thấp nhất hiện có / giữ nguyên. Không có mức thấp thì lựa chọn đó bị khoá kèm lý do (Client Playback không ép transcode, như [sync-policy](sync-policy.md)).

**Tài nguyên server**

24. Không bao giờ bắt Viewer chờ vì server bận; chờ là việc của Sync Policy. Server hết sức mã hoá lại thì người đến sau dùng chung một Variant đang chạy, không cao hơn mức máy họ xem được, kèm lý do.
25. Upload của server là ngân sách dùng chung của Client Playback; Host/admin thấy được nó đang dùng bao nhiêu.
26. Source live dùng cùng mô hình; với Host Screen, Host được biết mỗi mức thêm tốn máy của chính mình.

**Đổi giữa chừng và ghi nhớ**

27. Phòng không bao giờ chờ người đang tự đổi chất lượng, track hay phụ đề.
28. Viewer Settings được nhớ theo trình duyệt; track và phụ đề nhớ dạng ưu tiên ngôn ngữ, tự áp khi file có.

**Track và phụ đề** (chi tiết → phần chưa chốt "Track và phụ đề" trong [overview](overview.md))

29. Theo từng Viewer, cùng mô hình với chất lượng; chỉ khi file thật sự có. Lựa chọn nào buộc Transcode thì trade-off đó phải được nói ra.
30. Mục tiêu giữ đúng typesetting ASS (anime là use case chính).

**Thẻ pros/cons của Delivery Mode**

31. Thẻ nói được: Skew, độ trễ, giữ gốc được gì, tải server và upload, yêu cầu máy Viewer, tốc độ seek/vào giữa chừng, mức độ chọn riêng, và dự báo cho chính Room đang tạo. Mọi con số đo được hoặc ghi "chưa đo". Nội dung lấy từ `docs/scenarios.md`.

**Đo đạc**

32. Thay đổi Variant của từng Viewer được ghi cùng timeline Skew, để báo cáo trả lời được "hạ chất lượng có giúp Skew không" (so với nhóm đối chứng Free).

## Gợi ý cho team (không khoá)

- **Hai tầng Quality Ceiling**: instance giữ tạo trước hay không, số luồng mã hoá lại tối đa cùng lúc, ngân sách upload; Room giữ trần chất lượng và các mức được phép. "Server quá tải" báo Host vì Host sửa được (bỏ bớt mức, tạo trước).
- **Bậc độ phân giải**: 1440/1080/720/480/360 dưới gốc. Mặc định tạo khi cần; tạo trước chọn theo file hoặc library, kèm ước tính dung lượng và thời gian.
- **Nhãn**: dạng `1080p SDR · 23.976 fps · mã hoá lại · ~8 Mbit/s`; Auto ghi `Auto · đang phát 2160p HDR10 · 23.976 fps`. Playback Method bằng lời thường ("bản gốc / đổi vỏ, giữ nguyên hình tiếng / mã hoá lại"), tooltip ghi Direct Play / Remux / Transcode. Bitrate trên nhãn có "~" (ước tính); bitrate đo được nằm trong bảng "Nguồn và đang phát".
- **Bố cục lựa chọn**: nút chính "Chất lượng" (Auto + các Variant), mục "Âm thanh" ngang hàng; "Nâng cao" tách độ phân giải và fps; chỉnh trong Nâng cao thì nút chính hiện "Tuỳ chỉnh".
- **Bảng "Nguồn và đang phát"** cho mỗi Viewer, mỗi dòng chênh lệch có lý do (ví dụ Nguồn 2160p HEVC HDR10 · 23.976 · TrueHD 7.1 → Đang phát 1080p SDR · 23.976 · FLAC 7.1); dùng luôn làm công cụ đo.
- **Câu chữ khi khoá**: "Trình duyệt này không giải mã được AC-3. Đang phát bản chuyển sang FLAC 5.1, không mất chất lượng". Gợi ý Edge chỉ cho AC-3/E-AC-3 và chỉ viết "có thể" (từ Windows 11 24H2 tuỳ máy); DTS/TrueHD không gợi ý Edge, ghi chỉ app native giữ được object Atmos/DTS:X.
- **HDR trên màn không HDR** (cập nhật 2026-12-20, [#128](https://github.com/vantai162/Beko/issues/128)): mặc định dùng **Browser tone-mapping** nếu trình duyệt giải mã được 10-bit HDR (giữ nguyên bitstream Original, không tốn GPU server, không thêm độ trễ); bày **Server tone-mapping** dạng tuỳ chọn tường minh (khoá kèm lý do nếu server không có GPU và chưa tạo trước); tự rơi về Server tone-mapping nếu trình duyệt không giải mã được HDR/Dolby Vision; luôn ghi rõ đang dùng cách nào trong bảng "Nguồn và đang phát".
- **Âm thanh**: AAC nhiều kênh trần 640 kbit/s (theo Jellyfin, [audio-quality-model](../research/audio-quality-model.md)); thêm AAC stereo downmix ở server cho mạng yếu. Server Stream: vùng 128–256 kbit/s, bắt buộc `stereo=1`.
- **Khi bị hạ**: nhãn `1080p · tạm hạ từ 2160p`; một breadcrumb mỗi đợt hạ với [Giữ mức này] [Thử lại bản gốc] [Cài đặt]; lên lại thì chỉ đổi nhãn, không breadcrumb. Chất lượng của người khác xem qua tooltip trên chip trạng thái.
- **Chỉ âm thanh khi Lagging**: một nút "Tắt hình, giữ tiếng đúng nhịp phòng" trong thông báo Lagging.
- **Công tắc tạm hạ**: "Cho phép tạm hạ khi bị lag", tắt thì ghi "bạn sẽ bị nhảy thay vì hạ" (dưới Wait for All thì phòng chờ tới timeout rồi mới Skip).
- **Máy đuối**: Auto tự hạ kèm breadcrumb; chọn cố định thì đề xuất một lần ("Máy bạn đang rớt ~X% frame ở 2160p. Thử 1080p?" [Hạ] [Giữ]).
- **Away**: nhãn `Chỉ âm thanh` / `Mức thấp nhất hiện có (vd 360p · 23.976 fps)` / `Giữ nguyên`; khoá thì ghi "chỉ có bản gốc; trình duyệt sẽ tự tiết kiệm khi tab ẩn".
- **Dự báo**: "3/4 Viewer phát được Original; Lan cần mã hoá lại âm thanh (Chrome, TrueHD)"; trên thẻ pros/cons: "Client Playback: 4/4 phát Original · Server Stream: cần GPU, server không có".
- **Tải server**: tự đo upload, admin ghi đè được, hiện "server đang dùng X/Y Mbit/s"; không đo được thì để Degrade then Skip lo. Giới hạn instance hiện trên UI của Host dạng khoá kèm lý do. Source live: simulcast, Host chọn số mức, fps gốc là fps capture do Host đặt; Host Screen cảnh báo "mỗi bậc thêm tốn máy của bạn".
- **Đổi giữa chừng**: phát song song luồng cũ tới khi luồng mới sẵn sàng; dự phòng là đi qua Joining. Phụ đề text đổi tức thì.
- **Track và phụ đề**: file chỉ có 1 track thì selector khoá kèm lý do; ASS vẽ ở trình duyệt, không burn-in. Mỗi người một phụ đề không ảnh hưởng Skew (video giống hệt); chỉ burn-in làm khác luồng.

## Việc nghiên cứu phát sinh (thêm vào [research-issues](../process/research-issues.md))

- Media pipeline: tạo trước hay tạo khi cần (dung lượng, thời gian, GPU trong Docker, độ trễ khởi động encoder); dò fps thật, VFR, telecine; tone-map HDR của trình duyệt so với server; đổi Variant mượt (song song hay qua Joining).
- Đo upload của server (gộp vào nghiên cứu mạng khi self-host).
- YouTube IFrame API: có còn cho chọn chất lượng không (trong buổi grilling chỉ nhắc theo trí nhớ là API chọn chất lượng đã bị YouTube vô hiệu hoá; chưa kiểm).
- Các mức Opus của Server Stream (gộp với M2/M3 của [audio-quality-model](../research/audio-quality-model.md)).
- Ngưỡng tỉ lệ rớt frame để Auto hạ hoặc đề xuất hạ.

## Câu hỏi ban đầu

Người xem phim kỳ vọng gì về chất lượng, và ai được chọn gì?

- Chọn chất lượng theo từng Viewer hay theo cả Room? Host khoá được không?
- Direct Play / Remux / Transcode: khi nào tự động, khi nào cho chọn; mặc định "chất lượng tốt nhất máy xem được".
- Giữ nguyên chất lượng gốc (4K Blu-ray, HDR, fps cao như 60/120, anime 24fps): hứa đến đâu, giới hạn nào nói rõ với người dùng (tần số quét màn hình, codec trình duyệt, GPU server).
- Khi Degrade then Skip hạ chất lượng, người dùng thấy gì.
- Thẻ pros/cons của Delivery Mode trên UI cần nói những gì.
- Chất lượng **âm thanh**: có cho chọn không, ai chọn, theo mô hình nào (dựa trên [audio-quality-model](../research/audio-quality-model.md)).
- Tách chất lượng âm thanh khỏi chất lượng hình như YouTube: Viewer chỉnh riêng từng thứ (âm thanh, độ phân giải, frame rate). Theo research, Client Playback tách được vì MSE dùng SourceBuffer riêng cho audio và video; Server Stream tách được vì audio và video là hai track WebRTC riêng.
- Bộ tuỳ chọn phụ thuộc khả năng của trình duyệt/máy: ví dụ Chrome không phát AC-3; Edge phát được chỉ khi Windows có codec AC-3 (không còn kèm sẵn từ Windows 11 24H2), nên phải dò theo từng Viewer, không theo tên trình duyệt. UI chỉ hiện cái máy đó làm được, hay hiện hết và giải thích vì sao bị khoá? Gợi ý "dùng Edge để giữ âm thanh gốc" có nên có không?
- Mitigation khi máy không kham nổi: hạ âm thanh, hình, frame rate; ai quyết, tự động hay hỏi người dùng.
- Các mức chất lượng mà Degrade then Skip đi qua, và mức hình khi Viewer **Away** (setting "chỉ âm thanh / thấp / giữ nguyên"); thứ tự và cơ chế đã chốt ở [sync-policy](sync-policy.md).
