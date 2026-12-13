# Bộ file test dùng chung

File thật không nằm trong git. `scripts/test-media.sh` tải một clip nguồn có license mở rồi tạo mọi biến thể cần
cho Media Analysis, Variant và test của pipeline.

```bash
make testdata          # == scripts/test-media.sh
make testdata-verify   # == scripts/test-media.sh --verify
```

Cần `ffmpeg`, `ffprobe`, `node` (để kiểm đáp án) và `curl` (trừ khi truyền `--source`).
## Nguồn và license

Mặc định: **Sintel trailer**, © Blender Foundation, giấy phép **CC BY 3.0** (<https://durian.blender.org>). Mọi file
trong bộ này là biến thể tạo bằng FFmpeg từ clip đó, nên cùng license và cùng phần ghi công. Đổi nguồn bằng
`--source <file>` hoặc biến `BEKO_TESTDATA_SOURCE_URL`; khi đó license ghi trong `manifest.json` (mục `source`) phải
sửa theo nguồn mới.

## Đáp án

`manifest.json` là đáp án: mỗi file có codec, kích thước, fps (chuỗi hữu tỉ như `ffprobe` trả), `fpsKind`
(`cfr`/`vfr`), pix_fmt, HDR, danh sách track âm thanh và phụ đề. `--verify` chạy `ffprobe` trên từng file và so với
manifest; sai một trường là exit code 1. #53 và test tự động đọc cùng manifest này.

## File trong bộ

| id | Có gì | Để làm gì |
|---|---|---|
| `1080p-h264-sdr` | H.264 1080p, AAC stereo | Trường hợp cơ bản, Direct Play được |
| `2160p-hevc-hdr10` | HEVC 10-bit 4K, HDR10 | Nặng nhất cho dò codec và Quality Ceiling |
| `av1-1080p` | AV1 1080p | Chrome/Edge giải mã được, nhiều máy không |
| `anime-23.976-ass` | 23.976 fps, ASS typesetting phức tạp, font đính kèm | Phụ đề ASS và font trong MKV |
| `vfr` | VFR trong MP4 (bỏ frame đều) | Media Analysis phải thấy `avg_frame_rate < r_frame_rate` |
| `telecine-29.97` | Khai 29.97 với 2:3 pulldown, nội dung 23.976 | fps thật khác fps khai; `field_order` báo progressive nên phải dò bằng `idet` |
| `truehd-5.1` | TrueHD 6 kênh | Không trình duyệt nào giải mã được |
| `flac-7.1` | FLAC 8 kênh | Đầu ra của transcode, và là đường Surround thật |
| `dts-5.1` | DTS 6 kênh | Không trình duyệt nào giải mã được |
| `ac3-5.1` | AC-3 6 kênh | Edge phát được (nếu Windows có codec), Chrome không |
| `eac3-5.1` | E-AC-3 6 kênh | Như AC-3 |
| `aac-stereo` | AAC stereo | Âm thanh nhẹ nhất, dùng so sánh |
| `multi-track` | 2 track âm thanh (Main, Commentary), SRT + ASS forced | Chọn track theo Viewer |
| `external-subs` | Không track phụ đề, kèm `.srt` và `.ass` rời | Phụ đề file rời |
| `large-50gb` | > 50 GB (chỉ khi `--large`) | Đường 64-bit size, seek, tiến trình import |

PGS cần một file `.sup` sẵn: `scripts/test-media.sh --sup <file.sup>` thêm track PGS vào `multi-track`. FFmpeg giải mã
PGS nhưng không mã hoá được, nên tự tạo file bằng công cụ phụ đề (ví dụ Subtitle Edit, xuất `.sup`) hoặc lấy từ nguồn
có license cho phép.

## Tuỳ chọn

```
--out <dir>        thư mục ra (mặc định testdata/media/out, đã gitignore)
--source <file>    clip nguồn, bỏ qua bước tải
--duration <giây>  độ dài mỗi file (mặc định 10)
--only <id>[,...]  chỉ làm một số file
--font <file>      font đính kèm cho file anime ASS
--sup <file>       file PGS cho multi-track
--large            tạo thêm file > 50 GB
--force            làm lại file đã có
--verify           chỉ kiểm đáp án, không tạo mới
```

File đã có được dùng lại, nên chạy `make testdata` nhiều lần chỉ tạo phần còn thiếu. `--force` để làm lại.

## Ghi chú

- **Giới hạn của FFmpeg:**
  - **TrueHD tối đa 5.1:** encoder `truehd` không nhận 7.1, nên mức 8 kênh kiểm bằng `flac-7.1`.
  - **VFR phải là MP4:** MKV ghi lại `r_frame_rate` từ timestamp nên VFR bị "làm phẳng" thành CFR; MP4 giữ nguyên.
  - **Telecine:** `field_order` của file vẫn báo `progressive` dù nội dung là 2:3 pulldown; `--verify` dùng `idet` và
    phải thấy TFF nhiều hơn progressive. Đây đúng là lý do #53 cần dò bằng `idet`/`pullup` chứ không tin metadata.
- **File lớn không vào git:** `testdata/media/out/` và `tools/out/` đã gitignore; phần commit chỉ là script và manifest.
- **Chạy trên Windows:** cần `bash` (Git Bash) để chạy script; `--verify` cần `node`, `ffprobe` và `ffmpeg` (cho `idet`).
