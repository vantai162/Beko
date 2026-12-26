package stream

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"testing"
)

func mp4Box(kind string, parts ...[]byte) []byte {
	body := bytes.Join(parts, nil)
	return append(binary.BigEndian.AppendUint32(nil, uint32(8+len(body))), append([]byte(kind), body...)...)
}

func words(values ...uint32) []byte {
	var out []byte
	for _, value := range values {
		out = binary.BigEndian.AppendUint32(out, value)
	}
	return out
}

const testTimescale = 1000

// editMediaTimes: media_time của từng mục edit list, −1 là mục rỗng.
func testInit(editMediaTimes ...int32) []byte {
	mdhd := mp4Box("mdhd", words(0, 0, 0, testTimescale, 0, 0))
	var edts []byte
	if len(editMediaTimes) > 0 {
		elst := words(0, uint32(len(editMediaTimes)))
		for _, mediaTime := range editMediaTimes {
			elst = append(elst, words(0, uint32(mediaTime), 0x10000)...)
		}
		edts = mp4Box("edts", mp4Box("elst", elst))
	}
	return append(mp4Box("ftyp", []byte("isom")), mp4Box("moov", mp4Box("trak", edts, mp4Box("mdia", mdhd)))...)
}

// Một fragment hai frame, mỗi frame dài durationMs/2; cts là độ dời PTS của frame đầu.
func testFragment(decodeMs, durationMs, cts uint32, keyframe bool) []byte {
	flags := uint32(nonSyncSample)
	if keyframe {
		flags = 0
	}
	tfhd := mp4Box("tfhd", words(0x20008|0x20, 1, durationMs/2, nonSyncSample))
	tfdt := mp4Box("tfdt", words(0, decodeMs))
	trun := mp4Box("trun", words(0x1|0x4|0x800, 2, 0, flags, cts, 0))
	return append(mp4Box("moof", mp4Box("traf", tfhd, tfdt, trun)), mp4Box("mdat", []byte("data"))...)
}

func TestFragmentTimesFollowPresentationOrder(t *testing.T) {
	// Frame đầu decode ở 100, hiển thị ở 183; edit list bỏ 83 đầu tiên sau một mục rỗng.
	stream := bytes.Join([][]byte{
		testInit(-1, 83), testFragment(100, 1000, 83, true), testFragment(1100, 500, 40, false), mp4Box("mfra", nil),
	}, nil)
	reader := NewFragmentReader(bytes.NewReader(stream))
	init, err := reader.Init()
	if err != nil || !bytes.Equal(init, testInit(-1, 83)) {
		t.Fatalf("init sai: %v", err)
	}

	first, err := reader.Next()
	if err != nil {
		t.Fatal(err)
	}
	second, err := reader.Next()
	if err != nil {
		t.Fatal(err)
	}
	if first.StartS != 0.1 || first.EndS != 1.1 || !first.Keyframe {
		t.Errorf("fragment đầu = %.3f–%.3f keyframe %v", first.StartS, first.EndS, first.Keyframe)
	}
	if second.StartS != 1.1 || second.EndS != 1.6 || second.Keyframe {
		t.Errorf("fragment hai = %.3f–%.3f keyframe %v", second.StartS, second.EndS, second.Keyframe)
	}
	if !bytes.Equal(first.Data, testFragment(100, 1000, 83, true)) {
		t.Error("dữ liệu fragment phải giữ nguyên byte")
	}
	if _, err := reader.Next(); !errors.Is(err, io.EOF) {
		t.Errorf("hết luồng phải là EOF, được %v", err)
	}
}

func TestCutStreamIsAnErrorNotTheEndOfTheFilm(t *testing.T) {
	whole := append(testInit(), testFragment(0, 1000, 0, true)...)
	for cut := len(testInit()) + 1; cut < len(whole); cut++ {
		reader := NewFragmentReader(bytes.NewReader(whole[:cut]))
		if _, err := reader.Init(); err != nil {
			t.Fatal(err)
		}
		if _, err := reader.Next(); err == nil || errors.Is(err, io.EOF) && cut > len(testInit())+8 {
			t.Fatalf("cắt ở byte %d: lỗi = %v", cut, err)
		}
	}
}
