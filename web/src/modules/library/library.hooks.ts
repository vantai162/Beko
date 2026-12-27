import { App } from "antd";
import { useCallback, useEffect, useState } from "react";

import { clearRememberedAdminSession, loadRememberedAdminSession, saveRememberedAdminSession } from "~/lib/adminAuth";
import { ADMIN_TOKEN_HEADER, api, type AdminSessionTicket } from "~/lib/contracts";
import { AdminRequiredError, analyzeMediaFile, fetchLibrary, requestAdminSession } from "~/lib/library";
import { isPreEncodeFinished } from "~/lib/preEncode";
import type { LibraryEntry, PreEncodeResponse, PreEncodeStatusResponse } from "~/modules/library/library.types";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useAdminSession(): {
  session: AdminSessionTicket | null;
  signingIn: boolean;
  signInError: string | null;
  signIn: (adminPassword: string) => Promise<void>;
  expire: (reason: string) => void;
} {
  const [session, setSession] = useState(() => loadRememberedAdminSession(Date.now()));
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  const signIn = useCallback(async (adminPassword: string) => {
    setSigningIn(true);
    setSignInError(null);
    try {
      const ticket = await requestAdminSession(adminPassword);
      saveRememberedAdminSession(ticket);
      setSession(ticket);
    } catch (error) {
      setSignInError(messageOf(error));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const expire = useCallback((reason: string) => {
    clearRememberedAdminSession();
    setSession(null);
    setSignInError(reason);
  }, []);

  return { session, signingIn, signInError, signIn, expire };
}

// File trong thư mục media kèm Media Analysis. File mới được phân tích tự động (user-journey.md mục 6), mỗi lần một file để
// không giành CPU với Room đang phát; file lỗi chỉ thử lại khi người dùng bấm.
export function useLibrary(
  adminToken: string | null,
  onAdminExpired: (reason: string) => void,
): {
  entries: readonly LibraryEntry[];
  truncated: boolean;
  loading: boolean;
  loadError: string | null;
  analyzingPath: string | null;
  errors: Readonly<Record<string, string>>;
  retry: (path: string) => void;
  reload: () => void;
} {
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loadedSeq, setLoadedSeq] = useState(0);
  const [loadSeq, setLoadSeq] = useState(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [forced, setForced] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (adminToken === null) {
      return undefined;
    }
    let cancelled = false;
    fetchLibrary(adminToken)
      .then((library) => {
        if (!cancelled) {
          setEntries(library.entries);
          setTruncated(library.truncated);
          setLoadError(null);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        if (error instanceof AdminRequiredError) {
          onAdminExpired(error.message);
        } else {
          setLoadError(messageOf(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedSeq(loadSeq);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [adminToken, loadSeq, onAdminExpired]);

  const analyzingPath = entries.find((e) => e.analysis === null && errors[e.path] === undefined)?.path ?? null;
  const forceIdet = analyzingPath !== null && forced.has(analyzingPath);
  useEffect(() => {
    if (adminToken === null || analyzingPath === null) {
      return undefined;
    }
    let cancelled = false;
    analyzeMediaFile(adminToken, analyzingPath, forceIdet)
      .then(({ analysis }) => {
        if (!cancelled) {
          setEntries((prev) => prev.map((e) => (e.path === analyzingPath ? { ...e, analysis } : e)));
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrors((prev) => ({ ...prev, [analyzingPath]: messageOf(error) }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [adminToken, analyzingPath, forceIdet]);

  const retry = useCallback((path: string) => {
    setForced((prev) => new Set(prev).add(path));
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([failed]) => failed !== path)));
  }, []);
  const reload = useCallback(() => {
    setErrors({});
    setLoadSeq((seq) => seq + 1);
  }, []);

  return {
    entries,
    truncated,
    loading: adminToken !== null && loadedSeq !== loadSeq,
    loadError,
    analyzingPath,
    errors,
    retry,
    reload,
  };
}

// Lựa chọn UX: tiến độ tạo trước đổi theo phút nên hỏi lại mỗi 3 s là đủ.
const PRE_ENCODE_POLL_MS = 3_000;

// Tạo trước Variant (#57, quality.md mục 6): xem trạng thái và xin tạo trước cho một file hoặc cả library.
// Mặc định là tạo khi cần; tạo trước là tuỳ chọn, và hệ quả của lựa chọn luôn được hiện ra.
export function usePreEncode(adminToken: string | null): {
  status: PreEncodeStatusResponse | null;
  statusError: string | null;
  loading: boolean;
  start: (scope: "file" | "library", path: string) => Promise<PreEncodeResponse | null>;
} {
  const { message } = App.useApp();
  const [status, setStatus] = useState<PreEncodeStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (adminToken === null) {
      return;
    }
    try {
      const response = await fetch(api.libraryPreEncode, { headers: { [ADMIN_TOKEN_HEADER]: adminToken } });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      setStatus((await response.json()) as PreEncodeStatusResponse);
      setStatusError(null);
    } catch (err) {
      setStatusError(messageOf(err));
    }
  }, [adminToken]);

  const unfinished = status?.jobs.some((job) => !isPreEncodeFinished(job.state)) ?? false;
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const timer = unfinished ? setInterval(() => void refresh(), PRE_ENCODE_POLL_MS) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh, unfinished]);

  const start = useCallback(
    async (scope: "file" | "library", path: string): Promise<PreEncodeResponse | null> => {
      if (adminToken === null) {
        message.error("Cần admin password để tạo trước Variant.");
        return null;
      }
      setLoading(true);
      try {
        const response = await fetch(api.libraryPreEncode, {
          method: "POST",
          headers: { "Content-Type": "application/json", [ADMIN_TOKEN_HEADER]: adminToken },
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
        message.error(messageOf(err));
        return null;
      } finally {
        setLoading(false);
      }
    },
    [adminToken, message, refresh],
  );

  return { status, statusError, loading, start };
}
