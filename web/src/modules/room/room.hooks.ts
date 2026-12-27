import { App } from "antd";
import { useCallback, useEffect, useState } from "react";

import {
  clearRememberedAdminSession,
  loadRememberedAdminSession,
  loadViewerIdentity,
  saveRememberedAdminSession,
  saveViewerIdentity,
} from "~/lib/adminAuth";
import {
  ADMIN_TOKEN_HEADER,
  api,
  type AdminSessionStatus,
  type ApiErrorResponse,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type InstanceOverview,
  type RecordUploadMeasurementRequest,
  type SetUploadOverrideRequest,
} from "~/lib/contracts";
import { analyzeMediaFile, fetchLibrary, needsAnalysis, requestAdminSession } from "~/lib/library";
import type { LibraryEntry } from "~/modules/library/library.types";
import type { CreateRoomFormInput, RoomLobbyState } from "~/modules/room/room.types";

export function useRoomLobby(now: () => number = Date.now): {
  state: RoomLobbyState;
  modalOpen: boolean;
  openCreateModal: () => void;
  closeCreateModal: () => void;
  refreshOverview: () => Promise<void>;
  submitCreateRoom: (input: CreateRoomFormInput) => Promise<void>;
  forgetAdminAccess: () => void;
  setUploadOverrideMbps: (mbps: number | null) => Promise<boolean>;
  recordUploadMeasurement: (mbps: number) => Promise<boolean>;
  downloadTimeline: (roomId: string) => Promise<void>;
} {
  const { message } = App.useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [state, setState] = useState<RoomLobbyState>(() => {
    const remembered = loadRememberedAdminSession(now());
    const identity = loadViewerIdentity();
    return {
      overview: null,
      loadingOverview: true,
      overviewError: null,
      library: [],
      rememberedAdmin: remembered,
      initialHostDisplayName: identity.displayName,
      creating: false,
      createError: null,
      lastCreatedRoom: null,
    };
  });

  const refreshOverview = useCallback(async () => {
    try {
      const response = await fetch(api.instance);
      if (!response.ok) {
        throw new Error(`Coordinator trả HTTP ${response.status}`);
      }
      const overview = (await response.json()) as InstanceOverview;
      const storedToken = loadRememberedAdminSession(now());
      let validSession = storedToken;
      let library: readonly LibraryEntry[] = [];

      if (storedToken) {
        const verifyRes = await fetch(api.adminSession, {
          headers: { [ADMIN_TOKEN_HEADER]: storedToken.token },
        });
        if (!verifyRes.ok) {
          clearRememberedAdminSession();
          validSession = null;
        } else {
          const verified = (await verifyRes.json()) as AdminSessionStatus;
          if (!verified.valid) {
            clearRememberedAdminSession();
            validSession = null;
          } else {
            library = (await fetchLibrary(storedToken.token).catch(() => null))?.entries ?? [];
          }
        }
      }

      setState((prev) => ({
        ...prev,
        overview,
        loadingOverview: false,
        overviewError: null,
        library,
        rememberedAdmin: validSession,
      }));
    } catch (error) {
      setState((prev) => ({
        ...prev,
        loadingOverview: false,
        overviewError: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [now]);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  const openCreateModal = useCallback(() => {
    setState((prev) => ({ ...prev, createError: null }));
    setModalOpen(true);
  }, []);

  const closeCreateModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const forgetAdminAccess = useCallback(() => {
    clearRememberedAdminSession();
    setState((prev) => ({ ...prev, rememberedAdmin: null }));
    message.info("Đã xoá quyền admin đã nhớ khỏi trình duyệt.");
  }, [message]);

  // Upload on-demand: admin khai/ghi đè, hoặc nạp kết quả đo từ scripts/upload-probe.mjs. Không phát traffic nền.
  const postUploadBudget = useCallback(
    async (path: string, body: SetUploadOverrideRequest | RecordUploadMeasurementRequest) => {
      const session = loadRememberedAdminSession(now());
      if (!session) {
        message.warning("Cần quyền admin đã nhớ để đổi ngân sách upload.");
        return false;
      }
      try {
        const response = await fetch(path, {
          method: path === api.instanceUpload ? "PUT" : "POST",
          headers: { "Content-Type": "application/json", [ADMIN_TOKEN_HEADER]: session.token },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const error = (await response.json().catch(() => null)) as ApiErrorResponse | null;
          message.error(error?.message ?? `Không lưu được upload (HTTP ${response.status}).`);
          return false;
        }
        const overview = (await response.json()) as InstanceOverview;
        setState((prev) => ({ ...prev, overview }));
        message.success("Đã cập nhật ngân sách upload của instance.");
        return true;
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error));
        return false;
      }
    },
    [message, now],
  );

  const setUploadOverrideMbps = useCallback(
    (mbps: number | null) => postUploadBudget(api.instanceUpload, { mbps }),
    [postUploadBudget],
  );

  const recordUploadMeasurement = useCallback(
    (mbps: number) => postUploadBudget(api.instanceUploadMeasure, { mbps, measuredAtMs: null }),
    [postUploadBudget],
  );

  // Timeline Skew và sự kiện của Room (NDJSON, #20) cho scripts/skew-report.mjs; chỉ admin.
  const downloadTimeline = useCallback(
    async (roomId: string) => {
      const session = loadRememberedAdminSession(now());
      if (!session) {
        message.warning("Cần quyền admin đã nhớ để tải timeline.");
        return;
      }
      const response = await fetch(api.roomTelemetry(roomId), { headers: { [ADMIN_TOKEN_HEADER]: session.token } });
      if (!response.ok) {
        message.error(`Không tải được timeline: HTTP ${response.status}`);
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `beko-telemetry-${roomId}.ndjson`;
      link.click();
      URL.revokeObjectURL(url);
    },
    [message, now],
  );

  const submitCreateRoom = useCallback(
    async (input: CreateRoomFormInput) => {
      setState((prev) => ({ ...prev, creating: true, createError: null }));
      const identity = loadViewerIdentity();
      const storedSession = loadRememberedAdminSession(now());
      const usingSavedToken = storedSession !== null && input.adminPassword.length === 0;

      const payload: CreateRoomRequest = {
        adminPassword: input.adminPassword.length > 0 ? input.adminPassword : null,
        roomName: input.roomName.trim() || null,
        hostDisplayName: input.hostDisplayName.trim() || null,
        hostToken: identity.viewerToken,
        rememberAdmin: input.rememberAdmin,
        maxHeight: input.maxHeight,
        maxFps: input.maxFps,
        reservedUploadMbps: input.reservedUploadMbps,
        waitTimeoutMs: input.waitTimeoutMs,
        playbackControl: input.playbackControl,
        source: input.source,
        deliveryMode: input.deliveryMode,
        playoutPriority: input.playoutPriority,
        sourceTarget: input.sourceTarget.trim() || null,
        syncPolicy: input.syncPolicy,
      };

      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        if (usingSavedToken && storedSession) {
          headers[ADMIN_TOKEN_HEADER] = storedSession.token;
        }

        const target = input.sourceTarget.trim();
        if (needsAnalysis(input.source, target, state.library)) {
          const token = headers[ADMIN_TOKEN_HEADER] ?? (await requestAdminSession(input.adminPassword)).token;
          await analyzeMediaFile(token, target);
        }

        const res = await fetch(api.rooms, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as ApiErrorResponse | null;
          if (res.status === 401 && usingSavedToken) {
            clearRememberedAdminSession();
          }
          setState((prev) => ({
            ...prev,
            creating: false,
            rememberedAdmin: res.status === 401 && usingSavedToken ? null : prev.rememberedAdmin,
            createError: errBody ?? {
              code: `http_${res.status}`,
              message: `Không thể tạo Room (HTTP ${res.status}).`,
              remainingAttempts: null,
              lockedUntilMs: null,
              retryAfterMs: null,
            },
          }));
          return;
        }

        const created = (await res.json()) as CreateRoomResponse;
        saveViewerIdentity(created.hostToken, created.room.hostDisplayName);
        if (input.rememberAdmin && created.adminSession) {
          saveRememberedAdminSession(created.adminSession);
        }

        setState((prev) => ({
          ...prev,
          creating: false,
          createError: null,
          lastCreatedRoom: created,
          rememberedAdmin: input.rememberAdmin ? (created.adminSession ?? prev.rememberedAdmin) : prev.rememberedAdmin,
        }));
        setModalOpen(false);
        message.success(`Đã tạo ${created.room.name}; bạn là Host (${created.room.hostDisplayName}).`);
        await refreshOverview();
      } catch (error) {
        setState((prev) => ({
          ...prev,
          creating: false,
          createError: {
            code: "network_error",
            message: error instanceof Error ? error.message : String(error),
            remainingAttempts: null,
            lockedUntilMs: null,
            retryAfterMs: null,
          },
        }));
      }
    },
    [message, now, refreshOverview, state.library],
  );

  return {
    state,
    modalOpen,
    openCreateModal,
    closeCreateModal,
    refreshOverview,
    submitCreateRoom,
    forgetAdminAccess,
    setUploadOverrideMbps,
    recordUploadMeasurement,
    downloadTimeline,
  };
}
