import { App } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

import { clearRememberedAdminSession, loadRememberedAdminSession, saveRememberedAdminSession } from "~/lib/adminAuth";
import { ADMIN_TOKEN_HEADER, api, type AdminSessionTicket } from "~/lib/contracts";
import { AdminRequiredError, analyzeMediaFile, fetchLibrary, requestAdminSession } from "~/lib/library";
import {
  currentUpload,
  uploadMediaFile,
  uploadProblem,
  type UploadItem,
  type UploadProgress,
} from "~/lib/libraryUpload";
import { isPreEncodeFinished } from "~/lib/preEncode";
import type {
  LibraryEntry,
  LibraryUploadLimits,
  PreEncodeResponse,
  PreEncodeStatusResponse,
} from "~/modules/library/library.types";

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
  uploadLimits: LibraryUploadLimits;
  retry: (path: string) => void;
  refresh: () => void;
  reload: () => void;
} {
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [uploadLimits, setUploadLimits] = useState<LibraryUploadLimits>({ lockedReason: null, maxBytes: 0 });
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
          setUploadLimits(library.upload);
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
  const refresh = useCallback(() => setLoadSeq((seq) => seq + 1), []);
  const reload = useCallback(() => {
    setErrors({});
    refresh();
  }, [refresh]);

  return {
    entries,
    truncated,
    loading: adminToken !== null && loadedSeq !== loadSeq,
    loadError,
    analyzingPath,
    errors,
    uploadLimits,
    retry,
    refresh,
    reload,
  };
}

// Lựa chọn UX: đủ mượt cho thanh tiến độ; trình duyệt báo khoảng 20 lần mỗi giây.
const UPLOAD_PROGRESS_MS = 250;

// Tải Media File lên server, mỗi lần một file để không chia nhỏ đường mạng. Rời trang thì lượt đang tải bị huỷ.
export function useLibraryUpload(
  adminToken: string | null,
  existingNames: readonly string[],
  maxBytes: number,
  onUploaded: () => void,
  onAdminExpired: (reason: string) => void,
): {
  items: readonly UploadItem[];
  progress: UploadProgress | null;
  add: (files: readonly File[]) => void;
  cancel: (id: number) => void;
  clearFinished: () => void;
} {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const nextId = useRef(1);
  const current = currentUpload(items);

  const finish = useCallback((id: number, status: UploadItem["status"], error: string | null = null) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, status, error } : item)));
  }, []);

  useEffect(() => {
    if (adminToken === null || current === null) {
      return undefined;
    }
    const { id, file } = current;
    const controller = new AbortController();
    let reportedMs = -UPLOAD_PROGRESS_MS;
    const report = (loadedBytes: number, elapsedMs: number) => {
      if (elapsedMs - reportedMs >= UPLOAD_PROGRESS_MS || loadedBytes === file.size) {
        reportedMs = elapsedMs;
        setProgress({ id, loadedBytes, elapsedMs });
      }
    };
    uploadMediaFile(adminToken, file, report, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          finish(id, "done");
          onUploaded();
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        if (error instanceof AdminRequiredError) {
          onAdminExpired(error.message);
        } else {
          finish(id, "failed", messageOf(error));
        }
      });
    return () => controller.abort();
  }, [adminToken, current, finish, onAdminExpired, onUploaded]);

  const uploading = current !== null;
  useEffect(() => {
    if (!uploading) {
      return undefined;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  const add = (files: readonly File[]) => {
    const taken = new Set([
      ...existingNames,
      ...items.filter((item) => item.status === "waiting").map((item) => item.file.name),
    ]);
    const added = files.map((file): UploadItem => {
      const error = uploadProblem(file, taken, maxBytes);
      taken.add(file.name);
      return { id: nextId.current++, file, status: error === null ? "waiting" : "failed", error };
    });
    setItems((prev) => [...prev, ...added]);
  };
  const cancel = (id: number) => finish(id, "cancelled");
  const clearFinished = () => setItems((prev) => prev.filter((item) => item.status === "waiting"));

  return { items, progress, add, cancel, clearFinished };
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
