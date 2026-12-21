import { Alert, Card, Slider, Typography } from "antd";
import { useEffect, useState } from "react";

import {
  MANUAL_OFFSET_MAX_MS,
  MANUAL_OFFSET_MIN_MS,
  PERCEIVED_AUDIO_LATENCY_SOURCE,
  detectAudioDevice,
  type PerceivedAudioDevice,
} from "~/lib/skew/perceived";
import { usePerceivedSkew } from "~/modules/player/player.hooks";
import { tabularNums } from "~/shared/theme/tokens";

export type PerceivedSkewSettingsCardProps = {
  audioContext: { outputLatency?: number } | null;
  device?: PerceivedAudioDevice | null;
  renderSkewMs?: number | null;
  onSample?: (sample: { atMs: number; renderSkewMs: number; perceivedSkewMs: number }) => void;
};

const sourceLabels: Record<
  (typeof PERCEIVED_AUDIO_LATENCY_SOURCE)[keyof typeof PERCEIVED_AUDIO_LATENCY_SOURCE],
  string
> = {
  outputLatency: "outputLatency của trình duyệt",
  manual: "chỉnh thủ công",
  none: "chưa có bù",
};

export function PerceivedSkewSettingsCard({
  audioContext,
  device,
  renderSkewMs = null,
  onSample,
}: PerceivedSkewSettingsCardProps) {
  const [detected, setDetected] = useState<PerceivedAudioDevice | null>(null);

  useEffect(() => {
    if (device !== undefined || !navigator.mediaDevices?.enumerateDevices) {
      return;
    }
    let cancelled = false;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => {
        if (!cancelled) {
          setDetected(detectAudioDevice(devices));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [device]);

  const activeDevice = device === undefined ? detected : device;
  const { model, setManualOffsetMs } = usePerceivedSkew(audioContext, activeDevice, renderSkewMs, onSample);
  const { snapshot, lastSample } = model;

  return (
    <Card size="small" title="Perceived Skew · bù âm thanh">
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        Skew render đo ở mức frame; Perceived Skew là cái tai nghe thực nhận. Beko không đặt mục tiêu cho giá trị này,
        chỉ cho bạn bù độ trễ thiết bị.
      </Typography.Paragraph>

      <Typography.Text>Nguồn bù hiện tại: {sourceLabels[snapshot.source]}</Typography.Text>
      {activeDevice && <Typography.Text style={{ display: "block" }}>Thiết bị: {activeDevice.label}</Typography.Text>}
      <Typography.Text style={{ ...tabularNums, display: "block" }}>
        outputLatency: {snapshot.outputLatencyMs === null ? "không có" : `${snapshot.outputLatencyMs.toFixed(1)} ms`}
        {" · lệch thủ công: "}
        {snapshot.manualOffsetMs.toFixed(0)} ms
      </Typography.Text>
      <Typography.Text style={{ ...tabularNums, display: "block" }}>
        Tổng bù: {snapshot.compensationMs.toFixed(1)} ms
        {lastSample ? ` · Perceived Skew mẫu: ${lastSample.perceivedSkewMs.toFixed(1)} ms` : ""}
      </Typography.Text>

      <Slider
        min={MANUAL_OFFSET_MIN_MS}
        max={MANUAL_OFFSET_MAX_MS}
        step={5}
        value={snapshot.manualOffsetMs}
        onChange={setManualOffsetMs}
        aria-label="Lệch âm thanh thủ công (ms)"
      />
      <Typography.Text type="secondary" style={tabularNums}>
        Khoảng chỉnh {MANUAL_OFFSET_MIN_MS} … {MANUAL_OFFSET_MAX_MS} ms
      </Typography.Text>

      {snapshot.warning && <Alert type="warning" showIcon title={snapshot.warning} style={{ marginTop: 12 }} />}
    </Card>
  );
}
