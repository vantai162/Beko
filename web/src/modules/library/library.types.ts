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

// File trong thư mục media của instance; name là đường dẫn tính từ thư mục đó.
export type LibraryFolderFile = { path: string; name: string; sizeBytes: number; modifiedAtMs: number };
// lockedReason: vì sao không tải file lên được; null là tải được.
export type LibraryUploadLimits = { lockedReason: string | null; maxBytes: number };
export type LibraryFolder = { files: LibraryFolderFile[]; truncated: boolean; upload: LibraryUploadLimits };

// Một dòng của library; analysis null: chưa phân tích, hoặc file đã đổi từ lần phân tích trước.
export type LibraryEntry = { path: string; name: string; sizeBytes: number; analysis: MediaAnalysis | null };

export type AnalyzeMediaFileResponse = { analysis: MediaAnalysis; fromCache: boolean };

// Tạo trước Variant (#57): server/Beko.Server/Contracts/PreEncodeContracts.cs.
export type PreEncodeJobSpec = {
  jobId: string;
  scope: "file" | "library";
  path: string;
  targetHeight: number;
  capped: boolean;
  estimatedOutputBytes: number;
  estimatedEncodeMs: number;
  backend: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  reason: string;
  createdAtMs: number;
};

export type PreEncodeResponse = {
  jobs: PreEncodeJobSpec[];
  totalEstimatedOutputBytes: number;
  totalEstimatedEncodeMs: number;
  message: string;
};

export type PreEncodeStatusResponse = {
  allowPreEncode: boolean;
  hasGpu: boolean;
  message: string;
  jobs: PreEncodeJobSpec[];
};
