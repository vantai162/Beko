import { Alert, Flex, Space, Tag, Typography } from "antd";

import type { CostWarning, MediaAnalysis } from "~/modules/library/library.types";

type MediaAnalysisSummaryProps = {
  analysis: MediaAnalysis;
  fromCache: boolean;
};

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

// Màu cảnh báo theo mức nặng: cảnh báo phải hiện, không ẩn, nhưng nặng nhẹ khác nhau thì khác màu.
function warningColor(kind: string): "error" | "warning" | "default" {
  switch (kind) {
    case "dolbyVision":
    case "noVideo":
      return "error";
    case "telecine":
    case "vfr":
    case "interlaced":
    case "claimMismatch":
    case "highFps":
    case "hdr":
    case "heavyBitrate":
      return "warning";
    default:
      return "default";
  }
}

export function WarningTags({ warnings }: { warnings: readonly CostWarning[] }) {
  if (warnings.length === 0) {
    return <Tag color="success">Không có cảnh báo</Tag>;
  }
  return (
    <Space size={[4, 4]} wrap>
      {warnings.map((warning) => (
        <Tag key={warning.kind} color={warningColor(warning.kind)} title={warning.detail}>
          {warning.kind}
        </Tag>
      ))}
    </Space>
  );
}

// Tóm tắt Media Analysis hiện cạnh file trong library: file thật sự là gì (fps thật, HDR, track) và cái gì sẽ nặng.
export function MediaAnalysisSummary({ analysis, fromCache }: MediaAnalysisSummaryProps) {
  const { fps, video } = analysis;
  // fps thật khác fps file khai: Host phải được báo (quality.md mục 12).
  const fpsMismatch = fps.trueFps > 0 && Math.abs(fps.claimedFps - fps.trueFps) / fps.trueFps > 0.01;

  return (
    <Flex vertical gap="small">
      <Space size="small" wrap>
        <Typography.Text strong>{analysis.path.split(/[\\/]/).pop()}</Typography.Text>
        <Tag>{formatDuration(analysis.durationMs)}</Tag>
        <Tag>{formatSize(analysis.sizeBytes)}</Tag>
        <Tag>{analysis.formatName}</Tag>
        {fromCache && <Tag color="default">Đã lưu, không phân tích lại</Tag>}
      </Space>

      <Space size="small" wrap>
        <Typography.Text>
          fps thật <Typography.Text strong>{fps.trueFps.toFixed(3)}</Typography.Text>
          {fps.kind !== "cfr" ? ` (${fps.kind})` : ""}
        </Typography.Text>
        {fpsMismatch && (
          <Tag color="warning">
            File khai {fps.claimedFps.toFixed(3)} fps, thật là {fps.trueFps.toFixed(3)} fps
          </Tag>
        )}
        {video && (
          <Tag>
            {video.codec.toUpperCase()} {video.width}×{video.height} · {video.hdr}
            {video.interlaced ? " · interlace" : ""}
          </Tag>
        )}
        {analysis.audio.map((track, index) => (
          <Tag key={`${track.codec}-${index}`}>
            {track.codec.toUpperCase()} {track.channels}ch {track.language}
          </Tag>
        ))}
        {analysis.subtitles.length > 0 && <Tag>{analysis.subtitles.length} phụ đề</Tag>}
      </Space>

      <WarningTags warnings={analysis.warnings} />
      {analysis.warnings.map((warning) => (
        <Alert key={warning.kind} type="warning" showIcon={false} title={warning.detail} />
      ))}
    </Flex>
  );
}
