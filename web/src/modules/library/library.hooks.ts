import { App } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

import { ADMIN_TOKEN_HEADER, api } from "~/lib/contracts";
import { loadRememberedAdminSession } from "~/lib/adminAuth";
import type {
  AnalyzeMediaFileResponse,
  MediaAnalysis,
  PreEncodeResponse,
  PreEncodeStatusResponse,
} from "~/modules/library/library.types";

export type LibraryAnalysisState = {
  analysis: MediaAnalysis | null;
  fromCache: boolean;
  analyzing: boolean;
  error: string | null;
};

const EMPTY: LibraryAnalysisState = { analysis: null, fromCache: false, analyzing: false, error: null };

// Phân tích một Media File và nhớ kết quả theo nội dung file: file không đổi (cùng fileKey) thì không gọi lại,
// đúng như coordinator cũng không phân tích lại (quality.md mục 13, #55).
export function useMediaAnalysis(): {
  states: Record<string, LibraryAnalysisState>;
  analyze: (path: string, forceIdet?: boolean) => Promise<void>;
} {
  const { message } = App.useApp();
  const [states, setStates] = useState<Record<string, LibraryAnalysisState>>({});
  const inFlight = useRef<Set<string>>(new Set());

  const analyze = useCallback(
    async (path: string, forceIdet = false) => {
      if (inFlight.current.has(path)) {
        return;
      }
      inFlight.current.add(path);
      setStates((prev) => ({ ...prev, [path]: { ...(prev[path] ?? EMPTY), analyzing: true, error: null } }));
      try {
        const session = loadRememberedAdminSession(Date.now());
        if (!session) {
          throw new Error("Cần admin password để thêm file vào library.");
        }
        const response = await fetch(api.libraryAnalysis, {
          method: "POST",
          headers: { "Content-Type": "application/json", [ADMIN_TOKEN_HEADER]: session.token },
          body: JSON.stringify({ path, forceIdet }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? `Phân tích thất bại (HTTP ${response.status}).`);
        }
        const result = (await response.json()) as AnalyzeMediaFileResponse;
        setStates((prev) => ({
          ...prev,
          [path]: { analysis: result.analysis, fromCache: result.fromCache, analyzing: false, error: null },
        }));
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        setStates((prev) => ({ ...prev, [path]: { ...(prev[path] ?? EMPTY), analyzing: false, error: detail } }));
        message.error(`Không phân tích được file: ${detail}`);
      } finally {
        inFlight.current.delete(path);
      }
    },
    [message],
  );

  return { states, analyze };
}

// Tự phân tích khi một file mới xuất hiện trong danh sách (thêm file = một mục mới), không phân tích lại file đã có.
export function useAnalyzeAddedFiles(paths: readonly string[], analyze: (path: string) => Promise<void>): void {
  const seen = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const path of paths) {
      if (!seen.current.has(path)) {
        seen.current.add(path);
        void analyze(path);
      }
    }
  }, [paths, analyze]);
}

// Tạo trước Variant (#57, quality.md mục 6): xem trạng thái và xin tạo trước cho một file hoặc cả library.
// Mặc định là tạo khi cần; tạo trước là tuỳ chọn, và hệ quả của lựa chọn luôn được hiện ra.
export function usePreEncode(): {
  status: PreEncodeStatusResponse | null;
  loading: boolean;
  error: string | null;
  start: (scope: "file" | "library", path: string) => Promise<PreEncodeResponse | null>;
  refresh: () => Promise<void>;
} {
  const { message } = App.useApp();
  const [status, setStatus] = useState<PreEncodeStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const session = loadRememberedAdminSession(Date.now());
    if (!session) {
      setStatus(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(api.libraryPreEncode, { headers: { [ADMIN_TOKEN_HEADER]: session.token } });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `Không đọc được trạng thái tạo trước (HTTP ${response.status}).`);
      }
      setStatus((await response.json()) as PreEncodeStatusResponse);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setError(detail);
    } finally {
      setLoading(false);
    }
  }, []);

  const start = useCallback(
    async (scope: "file" | "library", path: string): Promise<PreEncodeResponse | null> => {
      const session = loadRememberedAdminSession(Date.now());
      if (!session) {
        message.error("Cần admin password để tạo trước Variant.");
        return null;
      }
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(api.libraryPreEncode, {
          method: "POST",
          headers: { "Content-Type": "application/json", [ADMIN_TOKEN_HEADER]: session.token },
          body: JSON.stringify({ scope, path }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? `Tạo trước thất bại (HTTP ${response.status}).`);
        }
        const result = (await response.json()) as PreEncodeResponse;
        message.success(result.message);
        await refresh();
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        setError(detail);
        message.error(detail);
        return null;
      } finally {
        setLoading(false);
      }
    },
    [message, refresh],
  );

  return { status, loading, error, start, refresh };
}
