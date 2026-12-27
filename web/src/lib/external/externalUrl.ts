import { classifyYouTubeError, extractYouTubeVideoId, type YouTubeErrorCategory } from "~/lib/sync/youtubeSync";

export type ParsedExternalTarget =
  | { kind: "empty" }
  | { kind: "invalid"; reason: string }
  | { kind: "youtube"; url: string; videoId: string }
  | { kind: "directVideo"; url: string };

export type ExternalPlaybackFailureKind = YouTubeErrorCategory | "invalidUrl" | "apiLoadFailed" | "directVideoError";

export type ExternalPlaybackFailure = {
  kind: ExternalPlaybackFailureKind;
  message: string;
  suggestVirtualBrowser: boolean;
  code?: number;
};

// Phân tích đường dẫn External URL để chọn đúng trình phát (YouTube IFrame API vs thẻ <video> trực tiếp).
export function parseExternalUrlTarget(rawTarget: string | null | undefined): ParsedExternalTarget {
  const trimmed = rawTarget?.trim() ?? "";
  if (!trimmed) {
    return { kind: "empty" };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return {
      kind: "invalid",
      reason: "Đường dẫn không hợp lệ. Hãy nhập URL đầy đủ bắt đầu bằng http:// hoặc https://.",
    };
  }

  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname.trim()) {
    return {
      kind: "invalid",
      reason: "External URL chỉ chấp nhận đường dẫn http:// hoặc https://.",
    };
  }

  const videoId = extractYouTubeVideoId(trimmed);
  if (videoId) {
    return { kind: "youtube", url: trimmed, videoId };
  }

  return { kind: "directVideo", url: trimmed };
}

export function formatExternalUrlSelectionHint(parsed: ParsedExternalTarget): {
  status: "info" | "success" | "error";
  text: string;
} {
  switch (parsed.kind) {
    case "empty":
      return {
        status: "info",
        text: "Dán link YouTube (watch, youtu.be, shorts, live) hoặc URL file video trực tiếp (.mp4/.webm). Mỗi Viewer tự tải trên trình duyệt riêng; Degrade then Skip chỉ còn Skip.",
      };
    case "invalid":
      return { status: "error", text: parsed.reason };
    case "youtube":
      return {
        status: "success",
        text: `Đã nhận diện video YouTube (${parsed.videoId}). Sync bằng YouTube IFrame API (bước tốc độ 0.05 + seek).`,
      };
    case "directVideo":
      return {
        status: "info",
        text: "Link video trực tiếp ngoài YouTube: trình duyệt Viewer thử phát bằng thẻ <video> HTML5 (cần server gốc cho phép CORS/hotlink).",
      };
  }
}

export function failureFromYouTubeError(code: number): ExternalPlaybackFailure {
  const classified = classifyYouTubeError(code);
  return {
    kind: classified.category,
    code,
    message: classified.userMessage,
    suggestVirtualBrowser: classified.category === "embedBlocked" || classified.category === "missingReferer",
  };
}

export function failureForApiLoadError(): ExternalPlaybackFailure {
  return {
    kind: "apiLoadFailed",
    message:
      "Không tải được YouTube IFrame API (có thể mất mạng hoặc trình chặn nội dung chặn youtube.com/iframe_api). Kiểm tra mạng hoặc tắt chặn cho trang này rồi thử lại.",
    suggestVirtualBrowser: true,
  };
}

export function failureForDirectVideoError(detail: string | null): ExternalPlaybackFailure {
  return {
    kind: "directVideoError",
    message:
      detail ??
      "Trình duyệt không tải hoặc giải mã được URL video ngoài này (có thể thiếu header CORS, sai định dạng hoặc link hỏng). Link phải trỏ thẳng tới file video; trang web có trình phát riêng cần Virtual Browser.",
    suggestVirtualBrowser: true,
  };
}
