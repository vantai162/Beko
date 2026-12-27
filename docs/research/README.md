# Research

Kết quả nghiên cứu đã làm, giữ lại làm nền cho code. Mỗi khẳng định có nguồn `[Sx]` ở cuối file; con số tự suy ra được
ghi rõ là *suy ra*. Research mới của team theo [quy trình issue nghiên cứu](../process/research-issues.md) và đặt ở đây,
tên file `<slug>.md`; script tái hiện số liệu đặt ở [`scripts/`](scripts/).

| File | Nội dung |
|---|---|
| [skew-budget.md](skew-budget.md) | Ngân sách Skew chống spoil |
| [drift-and-resync.md](drift-and-resync.md) | Drift và resync |
| [jellyfin-syncplay.md](jellyfin-syncplay.md) | Mổ xẻ Jellyfin SyncPlay |
| [audio-quality-model.md](audio-quality-model.md) | Mô hình chất lượng âm thanh (Spotify, YouTube) |
| [native-app-audio.md](native-app-audio.md) | App native: codec âm thanh và lợi ích so với web |
| [sfu-anatomy.md](sfu-anatomy.md) | Giải phẫu SFU (LiveKit, Neko, Pion): bảng must/should/won't cho media server |
| [service-boundary.md](service-boundary.md) | Ranh giới service C# / Go / web: ai giữ state, clock, signaling, contract |
| [state-persistence.md](state-persistence.md) | State và persistence: lưu gì, vòng đời, SQLite và schema |
| [skew-measurement.md](skew-measurement.md) | Đo Skew trong app: rVFC, sai số của phép đo, đo được gì theo (Delivery Mode, Source) |
| [playback-method.md](playback-method.md) | Playback Method và ma trận codec theo từng Viewer: ba API dò khả năng phát, bảng quyết định, Remux |
| [transcode-variants.md](transcode-variants.md) | Transcode và Variant: tạo trước hay khi cần, GPU trong Docker, tone-map HDR, dùng chung Variant |
  | [media-analysis-fps.md](media-analysis-fps.md) | Media Analysis: fps thật, VFR, telecine, interlace; tỉ lệ đúng của ba cách dò |
  | [variant-switching.md](variant-switching.md) | Đổi Variant giữa chừng mượt: đứng hình và lệch mốc thời gian khi đổi chất lượng/track, cho Client Playback và Server Stream |
| [hidden-tab-away.md](hidden-tab-away.md) | Tab bị ẩn trên Chrome/Edge (occlusion, pause/track video, WebRTC, timer throttling) và thiết kế Away |
| [client-playback-sync.md](client-playback-sync.md) | Clock sync, lệnh hẹn giờ và Drift Correction cho Client Playback; `playbackRate` trên Chrome; mục tiêu Skew (Client Playback, Media File) |
| [degrade-then-skip.md](degrade-then-skip.md) | Degrade then Skip trong app: ai quyết định gì, các mức, số đo lab khi hạ, nhảy và lên lại |
| [youtube-iframe-api.md](youtube-iframe-api.md) | YouTube IFrame API cho External URL (#81): chọn chất lượng, bước `setPlaybackRate` `0.05`, phân giải `getCurrentTime()`, `seekTo`, ToS, prototype 2–5 tab và mục tiêu Skew |
| [sync-zones.md](sync-zones.md) | Ngưỡng ba vùng In sync / Correcting / Lagging, ngưỡng Degrade then Skip, 11 điểm cần đo của drift-and-resync |
| [recovery-baseline.md](recovery-baseline.md) | Baseline thời gian hồi phục sau seek, resume, late join, reconnect; ngưỡng regression của lab |
| [media-delivery.md](media-delivery.md) | Thiết kế #47: Direct Play, Remux, Transcode từ server, dùng chung Variant, trục thời gian PTS; cổng đo PTS và bộ cờ ffmpeg đã chốt |
| [self-host-network.md](self-host-network.md) | Mạng khi self-host: port forwarding / TURN / tunnel, đo upload server và sai số |
| [pion-fanout-skew.md](pion-fanout-skew.md) | Prototype Pion fan-out tới 5 tab: Skew tự nhiên LAN/mạng hỗn hợp/throttling, phân rã nguồn lệch, NACK, SR theo PTS và `abs-capture-time` |
| [server-stream-sync.md](server-stream-sync.md) | Vòng điều khiển kín từng Viewer cho Server Stream: `jitterBufferTarget` so với `playout-delay`, độ trễ phải trả, đổi mạng và đổi Variant giữa chừng; mục tiêu Skew (Server Stream, Media File) |
