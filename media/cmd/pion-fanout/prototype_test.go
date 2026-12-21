package main

import (
	"math"
	"net"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
)

func TestMediaClockNTPAndWrapAround(t *testing.T) {
	baseWall := time.Date(2026, 12, 22, 0, 0, 0, 500_000_000, time.UTC)
	clk := MediaClock{
		BaseWall:  baseWall,
		BaseRTP:   math.MaxUint32 - 45000, // cách điểm tràn 32-bit đúng 0,5 s ở 90 kHz
		ClockRate: VideoClockRate,
	}

	afterOneSec := baseWall.Add(time.Second)
	rtpTS := clk.RTPAt(afterOneSec)
	wantRTP := uint32(44999)
	if rtpTS != wantRTP {
		t.Fatalf("RTPAt sau wrap-around = %d, muốn %d", rtpTS, wantRTP)
	}

	gotWall := clk.WallAt(rtpTS)
	diff := gotWall.Sub(afterOneSec)
	if diff < -time.Microsecond || diff > time.Microsecond {
		t.Fatalf("WallAt sau wrap-around lệch %v (got=%v, want=%v)", diff, gotWall, afterOneSec)
	}

	ntp := TimeToNTP(baseWall)
	wantSec := uint64(baseWall.Unix() + ntpEpochOffsetSeconds)
	if gotSec := ntp >> 32; gotSec != wantSec {
		t.Fatalf("NTP seconds = %d, muốn %d", gotSec, wantSec)
	}
	// 0,5 s = 0x80000000 ở phần lẻ 32-bit
	if gotFrac := uint32(ntp & 0xffffffff); gotFrac != 0x80000000 {
		t.Fatalf("NTP fraction = 0x%x, muốn 0x80000000", gotFrac)
	}
}

func TestIsRTPOrRTCP(t *testing.T) {
	if isRTPOrRTCP(nil) || isRTPOrRTCP([]byte{0x00, 0x01}) {
		t.Fatal("STUN không được phân loại là RTP/RTCP")
	}
	if isRTPOrRTCP([]byte{0x16, 0xfe, 0xfd}) {
		t.Fatal("DTLS không được phân loại là RTP/RTCP")
	}
	if !isRTPOrRTCP([]byte{0x80, 0x60}) {
		t.Fatal("RTP version 2 phải được nhận diện")
	}
	if !isRTPOrRTCP([]byte{0x80, 0xc8}) {
		t.Fatal("RTCP SR phải được nhận diện")
	}
}

func TestResolveProfileOverrides(t *testing.T) {
	q := map[string]string{"downDelayMs": "35", "downLossPct": "2.5", "downBwKbps": "1200"}
	p := resolveProfile("wan", func(k string) string { return q[k] })
	if p.DownDelayMs != 35 || p.DownLossPct != 2.5 || p.DownBandwidthKbps != 1200 || p.UpDelayMs != 20 {
		t.Fatalf("profile sau ghi đè không đúng: %+v", p)
	}
}

func TestNetemPacketConnPreservesSTUNAndDropsRTP(t *testing.T) {
	recvConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatal(err)
	}
	defer recvConn.Close()

	sendRaw, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatal(err)
	}
	// 100% mất gói RTP/RTCP, nhưng STUN (byte đầu 0x00) vẫn phải đi qua.
	netem := newNetemPacketConn(sendRaw, NetProfile{Name: "drop-all", DownLossPct: 100}, 42, time.Now)
	defer netem.Close()

	rtpPkt := []byte{0x80, 0x60, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0}
	if _, err := netem.WriteTo(rtpPkt, recvConn.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	stunPkt := []byte{0x00, 0x01, 0x00, 0x00}
	if _, err := netem.WriteTo(stunPkt, recvConn.LocalAddr()); err != nil {
		t.Fatal(err)
	}

	_ = recvConn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buf := make([]byte, 64)
	n, _, err := recvConn.ReadFrom(buf)
	if err != nil {
		t.Fatalf("gói STUN không tới đích: %v", err)
	}
	if n != len(stunPkt) || buf[0] != 0x00 {
		t.Fatalf("nhận nhầm gói: n=%d first=0x%x", n, buf[0])
	}
	stats := netem.Stats()
	if stats.DownDroppedRandom != 1 || stats.DownPacketsSent != 1 {
		t.Fatalf("thống kê netem sai: %+v", stats)
	}
}

func TestPTSSenderReportUsesMediaClock(t *testing.T) {
	baseWall := time.Date(2026, 12, 22, 1, 0, 0, 0, time.UTC)
	fixedNow := baseWall.Add(2500 * time.Millisecond)
	vClock := MediaClock{BaseWall: baseWall, BaseRTP: 100000, ClockRate: VideoClockRate}
	aClock := MediaClock{BaseWall: baseWall, BaseRTP: 50000, ClockRate: AudioClockRate}

	factory := newPTSSRFactory(time.Second, func() time.Time { return fixedNow }, vClock, aClock)
	ic, err := factory.NewInterceptor("test")
	if err != nil {
		t.Fatal(err)
	}
	ptsIC := ic.(*ptsSRInterceptor)
	defer ptsIC.Close()

	var captured []*rtcp.SenderReport
	rtcpWriter := interceptor.RTCPWriterFunc(func(pkts []rtcp.Packet, _ interceptor.Attributes) (int, error) {
		for _, p := range pkts {
			if sr, ok := p.(*rtcp.SenderReport); ok {
				captured = append(captured, sr)
			}
		}
		return 0, nil
	})
	rtpWriter := ptsIC.BindLocalStream(&interceptor.StreamInfo{
		SSRC:      777,
		MimeType:  "video/H264",
		ClockRate: VideoClockRate,
	}, interceptor.RTPWriterFunc(func(_ *rtp.Header, p []byte, _ interceptor.Attributes) (int, error) {
		return len(p), nil
	}))

	_, _ = rtpWriter.Write(&rtp.Header{Timestamp: 103000}, []byte{1, 2, 3, 4}, nil)
	ptsIC.sendAll(rtcpWriter)

	if len(captured) != 1 {
		t.Fatalf("số SR thu được = %d, muốn 1", len(captured))
	}
	sr := captured[0]
	wantRTP := uint32(100000 + 225000) // 2,5 s × 90000 Hz
	if sr.RTPTime != wantRTP {
		t.Fatalf("SR.RTPTime = %d, muốn %d", sr.RTPTime, wantRTP)
	}
	if sr.NTPTime != TimeToNTP(fixedNow) {
		t.Fatalf("SR.NTPTime = 0x%x, muốn 0x%x", sr.NTPTime, TimeToNTP(fixedNow))
	}
	if sr.PacketCount != 1 || sr.OctetCount != 4 {
		t.Fatalf("bộ đếm SR sai: packets=%d octets=%d", sr.PacketCount, sr.OctetCount)
	}
}
