package stream

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

// maxBoxBytes chặn một box hỏng khai kích thước vô lý làm cạn RAM. Đoạn 1 s ở 200 Mbit/s là 25 MB.
const maxBoxBytes = 256 << 20

// ISO/IEC 14496-12 mục 8.8.3.1: bit sample_is_non_sync_sample.
const nonSyncSample = 0x10000

// Fragment là một cặp moof + mdat của một track. Start và End theo trục PTS của file gốc, tính bằng giây.
type Fragment struct {
	StartS, EndS float64
	Keyframe     bool
	Data         []byte
}

// FragmentReader tách luồng fMP4 mà ffmpeg ghi ra stdout: mọi thứ tới hết moov là init, sau đó là từng fragment. Mỗi luồng
// chỉ có một track. O(n) theo số byte của luồng, giữ trong RAM tối đa một fragment.
type FragmentReader struct {
	r         io.Reader
	timescale float64
	// Độ dời từ thời gian decode sang PTS của frame đầu: B-frame, trừ phần edit list bỏ đi.
	shift    int64
	hasShift bool
	mediaCut int64
}

func NewFragmentReader(r io.Reader) *FragmentReader { return &FragmentReader{r: r} }

func (f *FragmentReader) Init() ([]byte, error) {
	var init []byte
	for {
		kind, data, err := readBox(f.r)
		if err != nil {
			return nil, err
		}
		init = append(init, data...)
		if kind != "moov" {
			continue
		}
		mdhd := findPath(data[8:], "trak", "mdia", "mdhd")
		timescaleAt := 12 + 8
		if len(mdhd) > 8 && mdhd[8] == 1 {
			timescaleAt = 12 + 16
		}
		if len(mdhd) < timescaleAt+4 {
			return nil, errors.New("moov không có timescale")
		}
		f.timescale = float64(binary.BigEndian.Uint32(mdhd[timescaleAt:]))
		if f.timescale == 0 {
			return nil, errors.New("timescale bằng 0")
		}
		f.mediaCut = firstMediaTime(findPath(data[8:], "trak", "edts", "elst"))
		return init, nil
	}
}

// Next trả io.EOF khi hết luồng. Box khác (mfra ở cuối) bị bỏ qua.
func (f *FragmentReader) Next() (Fragment, error) {
	for {
		kind, moof, err := readBox(f.r)
		if err != nil {
			return Fragment{}, err
		}
		if kind != "moof" {
			continue
		}
		timing, err := parseTraf(findPath(moof[8:], "traf"))
		if err != nil {
			return Fragment{}, err
		}
		kind, mdat, err := readBox(f.r)
		if err != nil {
			return Fragment{}, noEOF(err)
		}
		if kind != "mdat" {
			return Fragment{}, fmt.Errorf("sau moof là %q, không phải mdat", kind)
		}
		if !f.hasShift {
			f.shift, f.hasShift = timing.firstCts-f.mediaCut, true
		}
		start := timing.decodeStart + f.shift
		return Fragment{
			StartS:   float64(start) / f.timescale,
			EndS:     float64(start+timing.duration) / f.timescale,
			Keyframe: timing.keyframe,
			Data:     append(moof, mdat...),
		}, nil
	}
}

func readBox(r io.Reader) (string, []byte, error) {
	header := make([]byte, 8, 16)
	if _, err := io.ReadFull(r, header); err != nil {
		return "", nil, err
	}
	size := uint64(binary.BigEndian.Uint32(header))
	kind := string(header[4:8])
	if size == 1 {
		header = header[:16]
		if _, err := io.ReadFull(r, header[8:]); err != nil {
			return "", nil, noEOF(err)
		}
		size = binary.BigEndian.Uint64(header[8:])
	}
	if size < uint64(len(header)) || size > maxBoxBytes {
		return "", nil, fmt.Errorf("box %q có kích thước không hợp lệ: %d", kind, size)
	}
	data := make([]byte, size)
	copy(data, header)
	if _, err := io.ReadFull(r, data[len(header):]); err != nil {
		return "", nil, noEOF(err)
	}
	return kind, data, nil
}

// Hết dữ liệu ở giữa box là luồng bị cắt, không phải hết phim.
func noEOF(err error) error {
	if errors.Is(err, io.EOF) {
		return io.ErrUnexpectedEOF
	}
	return err
}

// findPath đi theo tên box lồng nhau, mỗi tầng lấy box đầu tiên; nil khi không có.
func findPath(data []byte, path ...string) []byte {
	for i, kind := range path {
		found := findBox(data, kind)
		if found == nil || i == len(path)-1 {
			return found
		}
		data = found[8:]
	}
	return nil
}

func findBox(data []byte, kind string) []byte {
	for len(data) >= 8 {
		size := int(binary.BigEndian.Uint32(data))
		if size < 8 || size > len(data) {
			return nil
		}
		if string(data[4:8]) == kind {
			return data[:size]
		}
		data = data[size:]
	}
	return nil
}

// firstMediaTime: mốc media của mục edit list đầu tiên không rỗng, đúng thứ Chromium trừ đi khi dựng timestamp
// (media-delivery.md mục 7, điểm 3).
func firstMediaTime(elst []byte) int64 {
	if len(elst) < 16 {
		return 0
	}
	version := elst[8]
	entry := 12
	if version == 1 {
		entry = 20
	}
	for at := 16; at+entry <= len(elst); at += entry {
		mediaTime := int64(int32(binary.BigEndian.Uint32(elst[at+4:])))
		if version == 1 {
			mediaTime = int64(binary.BigEndian.Uint64(elst[at+8:]))
		}
		if mediaTime >= 0 {
			return mediaTime
		}
	}
	return 0
}

type trafTiming struct {
	decodeStart int64
	duration    int64
	firstCts    int64
	keyframe    bool
}

var errBadTraf = errors.New("moof thiếu tfhd, tfdt hoặc trun, hoặc bị cắt")

func parseTraf(traf []byte) (trafTiming, error) {
	if traf == nil {
		return trafTiming{}, errBadTraf
	}
	tfhd, tfdt := findBox(traf[8:], "tfhd"), findBox(traf[8:], "tfdt")
	if len(tfhd) < 16 || len(tfdt) < 16 {
		return trafTiming{}, errBadTraf
	}
	var timing trafTiming
	if tfdt[8] == 1 {
		if len(tfdt) < 20 {
			return trafTiming{}, errBadTraf
		}
		timing.decodeStart = int64(binary.BigEndian.Uint64(tfdt[12:]))
	} else {
		timing.decodeStart = int64(binary.BigEndian.Uint32(tfdt[12:]))
	}

	flags := binary.BigEndian.Uint32(tfhd[8:]) & 0xffffff
	fields := fieldReader{data: tfhd[16:]}
	fields.skip(flags&0x1 != 0, 8)
	fields.skip(flags&0x2 != 0, 4)
	defaultDuration := fields.uint32(flags&0x8 != 0, 0)
	fields.skip(flags&0x10 != 0, 4)
	defaultFlags := fields.uint32(flags&0x20 != 0, 0)

	first := true
	for rest := traf[8:]; len(rest) >= 8; {
		size := int(binary.BigEndian.Uint32(rest))
		if size < 8 || size > len(rest) {
			return trafTiming{}, errBadTraf
		}
		trun := rest[:size]
		rest = rest[size:]
		if string(trun[4:8]) != "trun" {
			continue
		}
		if len(trun) < 16 {
			return trafTiming{}, errBadTraf
		}
		runFlags := binary.BigEndian.Uint32(trun[8:]) & 0xffffff
		count := binary.BigEndian.Uint32(trun[12:])
		fields := fieldReader{data: trun[16:]}
		fields.skip(runFlags&0x1 != 0, 4)
		firstFlags := fields.uint32(runFlags&0x4 != 0, defaultFlags)
		for i := range count {
			if fields.short {
				return trafTiming{}, errBadTraf
			}
			timing.duration += int64(fields.uint32(runFlags&0x100 != 0, defaultDuration))
			fields.skip(runFlags&0x200 != 0, 4)
			sampleFlags := fields.uint32(runFlags&0x400 != 0, defaultFlags)
			cts := int64(int32(fields.uint32(runFlags&0x800 != 0, 0)))
			if first {
				if i == 0 && runFlags&0x4 != 0 {
					sampleFlags = firstFlags
				}
				timing.keyframe = sampleFlags&nonSyncSample == 0
				timing.firstCts = cts
				first = false
			}
		}
		if fields.short {
			return trafTiming{}, errBadTraf
		}
	}
	if first {
		return trafTiming{}, errBadTraf
	}
	return timing, nil
}

type fieldReader struct {
	data  []byte
	short bool
}

func (f *fieldReader) skip(present bool, size int) {
	if !present {
		return
	}
	if len(f.data) < size {
		f.short = true
		return
	}
	f.data = f.data[size:]
}

func (f *fieldReader) uint32(present bool, fallback uint32) uint32 {
	if !present {
		return fallback
	}
	if len(f.data) < 4 {
		f.short = true
		return 0
	}
	value := binary.BigEndian.Uint32(f.data)
	f.data = f.data[4:]
	return value
}
