// Prototype #70: tạo và nạp sẵn nguồn video H.264 (có dải 12-bit đánh số frame giống playout-lab.sh) và âm thanh Opus
// vào RAM để vòng lặp fan-out không chịu jitter đĩa khi đo Skew.
package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/pion/webrtc/v4/pkg/media/h264reader"
	"github.com/pion/webrtc/v4/pkg/media/oggreader"
)

type VideoFrame struct {
	Index    int
	Keyframe bool
	AnnexB   []byte
}

type AudioFrame struct {
	Payload []byte
	Samples uint32
}

type MediaAssets struct {
	FPS         int
	BitrateKbps int
	VideoFrames []VideoFrame
	AudioFrames []AudioFrame
	// LowVideoFrames cùng số frame và cùng vị trí keyframe với VideoFrames.
	LowVideoFrames []VideoFrame
	VideoPath      string
	AudioPath      string
	KeyframeStep   int
}

// ensureTestMedia tạo cặp video H.264 Baseline (không B-frame, repeat-headers=1, GOP = fps) và Opus 20 ms nếu chưa có.
func ensureTestMedia(dir string, fps, durationS, bitrateKbps int) (videoPath, audioPath string, err error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", "", err
	}
	videoPath = filepath.Join(dir, fmt.Sprintf("testsrc-%dfps-%dk-s1.h264", fps, bitrateKbps))
	audioPath = filepath.Join(dir, fmt.Sprintf("sine-%ds.ogg", durationS))

	if _, err := os.Stat(videoPath); os.IsNotExist(err) {
		// Dải 12 ô đen/trắng ở mép trên mã hoá số thứ tự frame (bit thấp bên trái), cùng chuẩn với playout-lab.sh
		// để đối chứng rtpTimestamp với đúng frame hình thực tế trình duyệt vẽ ra.
		strip := "geq=lum='if(lt(Y,H/15),255*mod(floor(N/pow(2,floor(X*12/W))),2),lum(X,Y))':cb='if(lt(Y,H/15),128,cb(X,Y))':cr='if(lt(Y,H/15),128,cr(X,Y))'"
		resolution := "1280x720"
		if bitrateKbps < 1000 {
			resolution = "640x360"
		}
		// Không dùng -tune zerolatency mặc định vì nó bật sliced-threads (nhiều slice/frame); ép slices=1 để mỗi
		// frame là đúng một NALU VCL, không B-frame và lặp SPS/PPS ở mỗi keyframe.
		cmd := exec.Command("ffmpeg",
			"-y", "-loglevel", "error",
			"-f", "lavfi", "-i", fmt.Sprintf("testsrc2=size=%s:rate=%d", resolution, fps),
			"-t", fmt.Sprintf("%d", durationS),
			"-vf", strip,
			"-c:v", "libx264",
			"-preset", "veryfast",
			"-profile:v", "baseline",
			"-level", "3.1",
			"-pix_fmt", "yuv420p",
			"-b:v", fmt.Sprintf("%dk", bitrateKbps),
			"-maxrate", fmt.Sprintf("%dk", bitrateKbps),
			"-bufsize", fmt.Sprintf("%dk", bitrateKbps*2),
			"-g", fmt.Sprintf("%d", fps),
			"-keyint_min", fmt.Sprintf("%d", fps),
			"-sc_threshold", "0",
			"-bf", "0",
			"-x264-params", "repeat-headers=1:slices=1:sliced-threads=0:rc-lookahead=0:sync-lookahead=0",
			"-f", "h264",
			videoPath,
		)
		if out, runErr := cmd.CombinedOutput(); runErr != nil {
			return "", "", fmt.Errorf("ffmpeg tạo video lỗi: %w (%s)", runErr, string(out))
		}
	}

	if _, err := os.Stat(audioPath); os.IsNotExist(err) {
		cmd := exec.Command("ffmpeg",
			"-y", "-loglevel", "error",
			"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
			"-t", fmt.Sprintf("%d", durationS),
			"-c:a", "libopus",
			"-b:a", "128k",
			"-ac", "2",
			"-frame_duration", "20",
			"-page_duration", "20000",
			"-f", "ogg",
			audioPath,
		)
		if out, runErr := cmd.CombinedOutput(); runErr != nil {
			return "", "", fmt.Errorf("ffmpeg tạo audio lỗi: %w (%s)", runErr, string(out))
		}
	}

	return videoPath, audioPath, nil
}

func loadH264Frames(path string) ([]VideoFrame, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	reader, err := h264reader.NewReader(f)
	if err != nil {
		return nil, err
	}

	startCode := []byte{0x00, 0x00, 0x00, 0x01}
	var frames []VideoFrame
	var pending bytes.Buffer
	var sps, pps []byte

	for {
		nal, err := reader.NextNAL()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch nal.UnitType {
		case h264reader.NalUnitTypeSPS:
			sps = append([]byte(nil), nal.Data...)
			pending.Write(startCode)
			pending.Write(nal.Data)
		case h264reader.NalUnitTypePPS:
			pps = append([]byte(nil), nal.Data...)
			pending.Write(startCode)
			pending.Write(nal.Data)
		case h264reader.NalUnitTypeSEI, h264reader.NalUnitTypeAUD:
			continue
		case h264reader.NalUnitTypeCodedSliceIdr, h264reader.NalUnitTypeCodedSliceNonIdr:
			isIDR := nal.UnitType == h264reader.NalUnitTypeCodedSliceIdr
			var au bytes.Buffer
			if isIDR && pending.Len() == 0 && len(sps) > 0 && len(pps) > 0 {
				au.Write(startCode)
				au.Write(sps)
				au.Write(startCode)
				au.Write(pps)
			} else if pending.Len() > 0 {
				au.Write(pending.Bytes())
				pending.Reset()
			}
			au.Write(startCode)
			au.Write(nal.Data)
			frames = append(frames, VideoFrame{
				Index:    len(frames),
				Keyframe: isIDR,
				AnnexB:   au.Bytes(),
			})
		}
	}
	if len(frames) == 0 {
		return nil, fmt.Errorf("không đọc được frame H.264 nào từ %s", path)
	}
	return frames, nil
}

func loadOpusFrames(path string) ([]AudioFrame, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	ogg, _, err := oggreader.NewWith(f)
	if err != nil {
		return nil, err
	}
	var frames []AudioFrame
	var lastGranule uint64
	for {
		pageData, pageHeader, err := ogg.ParseNextPage()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if len(pageData) == 0 {
			continue
		}
		// Bỏ qua trang OpusTags / header (granule = 0).
		if pageHeader.GranulePosition == 0 {
			continue
		}
		samples := uint32(960)
		if lastGranule > 0 && pageHeader.GranulePosition > lastGranule {
			diff := pageHeader.GranulePosition - lastGranule
			if diff > 0 && diff <= 48000 {
				samples = uint32(diff)
			}
		}
		lastGranule = pageHeader.GranulePosition
		cp := append([]byte(nil), pageData...)
		frames = append(frames, AudioFrame{Payload: cp, Samples: samples})
	}
	if len(frames) == 0 {
		return nil, fmt.Errorf("không đọc được gói Opus nào từ %s", path)
	}
	return frames, nil
}
