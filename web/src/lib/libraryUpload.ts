import { ADMIN_TOKEN_HEADER, api, type ApiErrorResponse } from "~/lib/contracts";
import { AdminRequiredError } from "~/lib/library";
import { formatPreEncodeSize } from "~/lib/preEncode";
import type { LibraryFolderFile } from "~/modules/library/library.types";

// Đổi cùng LibraryUploadPolicy ở server/Beko.Server/Domain/LibraryUploadPolicy.cs.
export const MEDIA_FILE_EXTENSIONS = [".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".ts", ".m2ts"] as const;

export type UploadStatus = "waiting" | "done" | "failed" | "cancelled";
export type UploadItem = { id: number; file: File; status: UploadStatus; error: string | null };
export type UploadProgress = { id: number; loadedBytes: number; elapsedMs: number };

// Báo ngay lúc chọn file những lỗi mà server chỉ nói được sau khi đã nhận yêu cầu.
export function uploadProblem(
  file: { name: string; size: number },
  takenNames: ReadonlySet<string>,
  maxBytes: number,
): string | null {
  const name = file.name.toLowerCase();
  if (!MEDIA_FILE_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return `Không phải file video được hỗ trợ (${MEDIA_FILE_EXTENSIONS.join(", ")}).`;
  }
  if (file.size === 0) {
    return "File trống.";
  }
  if (file.size > maxBytes) {
    return `Server chỉ còn nhận được ${formatPreEncodeSize(maxBytes)}, file này ${formatPreEncodeSize(file.size)}.`;
  }
  return takenNames.has(file.name) ? "Thư mục media đã có file trùng tên. Đổi tên file rồi tải lại." : null;
}

// Mỗi lần một file: file đầu tiên còn chờ chính là file đang tải.
export function currentUpload(items: readonly UploadItem[]): UploadItem | null {
  return items.find((item) => item.status === "waiting") ?? null;
}

export function remainingUploadMs(progress: UploadProgress, totalBytes: number): number | null {
  return progress.loadedBytes > 0
    ? (progress.elapsedMs * (totalBytes - progress.loadedBytes)) / progress.loadedBytes
    : null;
}

// XMLHttpRequest vì fetch không báo được tiến độ gửi.
export function uploadMediaFile(
  adminToken: string,
  file: File,
  onProgress: (loadedBytes: number, elapsedMs: number) => void,
  signal: AbortSignal,
): Promise<LibraryFolderFile> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let startedAt = 0;
    request.open("PUT", api.libraryMediaFile(file.name));
    request.setRequestHeader(ADMIN_TOKEN_HEADER, adminToken);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.responseType = "json";
    request.upload.onloadstart = (event) => {
      startedAt = event.timeStamp;
    };
    request.upload.onprogress = (event) => onProgress(event.loaded, event.timeStamp - startedAt);
    request.onload = () => {
      if (request.status === 201) {
        resolve(request.response as LibraryFolderFile);
        return;
      }
      const body = request.response as ApiErrorResponse | null;
      const message = body?.message ?? `Tải lên thất bại (HTTP ${request.status}).`;
      reject(request.status === 401 ? new AdminRequiredError(message) : new Error(message));
    };
    request.onerror = () => reject(new Error("Mất kết nối tới server khi đang tải lên."));
    request.onabort = () => reject(new Error("Đã huỷ."));
    signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(file);
  });
}
