import { ADMIN_TOKEN_HEADER, api, type AdminSessionTicket, type ApiErrorResponse } from "~/lib/contracts";
import type {
  AnalyzeMediaFileResponse,
  LibraryEntry,
  LibraryFolder,
  LibraryUploadLimits,
  MediaAnalysis,
} from "~/modules/library/library.types";

export type LibrarySnapshot = { entries: LibraryEntry[]; truncated: boolean; upload: LibraryUploadLimits };

// Ghép file đang có trong thư mục media với Media Analysis đã lưu. File đã đổi từ lần phân tích thì coi như chưa phân tích.
export function mergeLibrary(folder: LibraryFolder, analyses: readonly MediaAnalysis[]): LibraryEntry[] {
  const byPath = new Map(analyses.map((analysis) => [analysis.path, analysis]));
  return folder.files.map((file) => {
    const analysis = byPath.get(file.path);
    const current = analysis?.sizeBytes === file.sizeBytes && analysis.modifiedAtMs === file.modifiedAtMs;
    return { path: file.path, name: file.name, sizeBytes: file.sizeBytes, analysis: current ? analysis : null };
  });
}

// Quyền admin đã nhớ hết hạn hoặc server đã khởi động lại: phải nhập lại password.
export class AdminRequiredError extends Error {}

async function readOrThrow<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiErrorResponse | null;
    const message = body?.message ?? `${fallback} (HTTP ${response.status}).`;
    throw response.status === 401 ? new AdminRequiredError(message) : new Error(message);
  }
  return (await response.json()) as T;
}

export async function fetchLibrary(adminToken: string): Promise<LibrarySnapshot> {
  const headers = { [ADMIN_TOKEN_HEADER]: adminToken };
  const [folder, analyses] = await Promise.all([
    fetch(api.libraryMediaFiles, { headers }).then((r) =>
      readOrThrow<LibraryFolder>(r, "Không đọc được thư mục media"),
    ),
    fetch(api.libraryFiles, { headers }).then((r) => readOrThrow<MediaAnalysis[]>(r, "Không đọc được library")),
  ]);
  return {
    entries: mergeLibrary(folder, analyses),
    truncated: folder.truncated,
    upload: folder.upload,
  };
}

export async function requestAdminSession(adminPassword: string): Promise<AdminSessionTicket> {
  const response = await fetch(api.adminSession, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ adminPassword }),
  });
  return readOrThrow<AdminSessionTicket>(response, "Không xác thực được admin password");
}

export async function analyzeMediaFile(
  adminToken: string,
  path: string,
  forceIdet = false,
): Promise<AnalyzeMediaFileResponse> {
  const response = await fetch(api.libraryAnalysis, {
    method: "POST",
    headers: { "Content-Type": "application/json", [ADMIN_TOKEN_HEADER]: adminToken },
    body: JSON.stringify({ path, forceIdet }),
  });
  return readOrThrow<AnalyzeMediaFileResponse>(response, "Phân tích thất bại");
}

// Host chọn file từ danh sách (đường dẫn đầy đủ) hoặc gõ đường dẫn tính từ thư mục media.
export function findAnalysis(target: string, entries: readonly LibraryEntry[]): MediaAnalysis | null {
  return entries.find((e) => e.path === target || e.name === target)?.analysis ?? null;
}

// Chưa có Media Analysis thì Room không biết track nào để phát, nên phải phân tích trước khi đặt làm Source.
export function needsAnalysis(source: string, target: string, entries: readonly LibraryEntry[]): boolean {
  return source === "mediaFile" && target !== "" && findAnalysis(target, entries) === null;
}
