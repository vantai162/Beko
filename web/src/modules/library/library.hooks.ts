import { App } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

import { ADMIN_TOKEN_HEADER, api } from "~/lib/contracts";
import { loadRememberedAdminSession } from "~/lib/adminAuth";
import type { AnalyzeMediaFileResponse, MediaAnalysis } from "~/modules/library/library.types";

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
