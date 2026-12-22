// Kiểu dữ liệu cho trang Library (#55): kết quả Media Analysis của một file, như coordinator trả về
// (server/Beko.Server/Contracts/LibraryContracts.cs; đổi cùng web/src/lib/contracts.ts).

export type FpsVerdict = {
  trueFps: number;
  claimedFps: number;
  // "cfr" | "vfr" | "telecine" | "interlaced"
  kind: string;
  // "metadata" | "pts" | "idet": đã phải chạy tới tầng nào.
  tier: string;
  fieldOrder: string;
  framesAnalyzed: number;
  telecineFrames: number;
};

export type VideoTrackInfo = {
  codec: string;
  width: number;
  height: number;
  pixFmt: string;
  hdr: string;
  interlaced: boolean;
  bitrateBps: number;
};

export type AudioTrackInfo = { codec: string; channels: number; language: string };
export type SubtitleTrackInfo = { codec: string; language: string };

// Cảnh báo chi phí: Kind để chọn icon/màu, Detail là câu giải thích hiện cho Host.
export type CostWarning = { kind: string; detail: string };

export type MediaAnalysis = {
  fileKey: string;
  path: string;
  formatName: string;
  durationMs: number;
  fps: FpsVerdict;
  video: VideoTrackInfo | null;
  audio: AudioTrackInfo[];
  subtitles: SubtitleTrackInfo[];
  warnings: CostWarning[];
  analyzedAtMs: number;
  sizeBytes: number;
  modifiedAtMs: number;
};

export type AnalyzeMediaFileResponse = { analysis: MediaAnalysis; fromCache: boolean };
