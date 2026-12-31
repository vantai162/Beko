import { Alert, App, Button, Card, Flex, Space, Tag, Typography } from "antd";
import { useMemo, useState } from "react";

import type {
  InstanceOverview,
  RoomSkewSummary,
  RoomSourceSpec,
  RoomViewer,
  SetSourceRequest,
  SourceMediaSummary,
  ViewerCapabilitySnapshot,
} from "~/lib/contracts";
import { formatExternalUrlSelectionHint, parseExternalUrlTarget } from "~/lib/external/externalUrl";
import { loadRememberedAdminSession } from "~/lib/adminAuth";
import { analyzeMediaFile, findAnalysis, needsAnalysis } from "~/lib/library";
import { computeRoomForecast } from "~/lib/scenarios/forecast";
import { DELIVERY_MODE_LABELS, PLAYOUT_PRIORITY_LABELS, SOURCE_LABELS } from "~/lib/source/sourceRules";
import type { LibraryEntry } from "~/modules/library/library.types";
import { SourceDeliverySelector, type SourceDeliveryDraft } from "~/modules/room/components/SourceDeliverySelector";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

type RoomSourceCardProps = {
  roomSource: RoomSourceSpec;
  sourceSeq: number;
  isHost: boolean;
  joined: boolean;
  overview: InstanceOverview | null;
  skewSummary: RoomSkewSummary | null;
  library: readonly LibraryEntry[];
  viewers: readonly RoomViewer[];
  viewerCapabilities: readonly ViewerCapabilitySnapshot[];
  onChangeSource: (request: SetSourceRequest) => Promise<void>;
};

export function RoomSourceCard({
  roomSource,
  sourceSeq,
  isHost,
  joined,
  overview,
  skewSummary,
  library,
  viewers,
  viewerCapabilities,
  onChangeSource,
}: RoomSourceCardProps) {
  const { message } = App.useApp();
  const [submitting, setSubmitting] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [draft, setDraft] = useState<SourceDeliveryDraft>(() => ({
    source: roomSource.source,
    deliveryMode: roomSource.deliveryMode,
    playoutPriority: roomSource.playoutPriority,
    target: roomSource.target ?? "",
  }));

  const normalizedDraftTarget = draft.target.trim();
  const normalizedCurrentTarget = (roomSource.target ?? "").trim();
  const externalHint =
    draft.source === "externalUrl" ? formatExternalUrlSelectionHint(parseExternalUrlTarget(draft.target)) : null;
  const hasChanges =
    draft.source !== roomSource.source ||
    draft.deliveryMode !== roomSource.deliveryMode ||
    draft.playoutPriority !== roomSource.playoutPriority ||
    normalizedDraftTarget !== normalizedCurrentTarget;

  const previewMedia = useMemo((): SourceMediaSummary | null => {
    if (draft.source !== "mediaFile") {
      return null;
    }
    if (normalizedDraftTarget) {
      const matched = findAnalysis(normalizedDraftTarget, library);
      if (matched) {
        return {
          path: matched.path,
          formatName: matched.formatName,
          durationMs: matched.durationMs,
          fps: matched.fps,
          video: matched.video,
          audio: matched.audio,
          warnings: matched.warnings,
        };
      }
    }
    return hasChanges ? null : roomSource.media;
  }, [draft.source, hasChanges, library, normalizedDraftTarget, roomSource.media]);

  const roomForecast = useMemo(
    () =>
      computeRoomForecast({
        source: draft.source,
        deliveryMode: draft.deliveryMode,
        playoutPriority: draft.playoutPriority,
        mediaSummary: previewMedia,
        overview,
        viewers,
        viewerCapabilities: hasChanges ? [] : viewerCapabilities,
        sourceSeq: hasChanges ? undefined : sourceSeq,
        isDraftPreview: hasChanges,
        skewSummary,
      }),
    [
      draft.deliveryMode,
      draft.playoutPriority,
      draft.source,
      hasChanges,
      overview,
      previewMedia,
      skewSummary,
      sourceSeq,
      viewerCapabilities,
      viewers,
    ],
  );

  const handleApply = async () => {
    setSubmitting(true);
    try {
      const admin = loadRememberedAdminSession(Date.now());
      if (admin && needsAnalysis(draft.source, normalizedDraftTarget, library)) {
        setAnalyzing(true);
        await analyzeMediaFile(admin.token, normalizedDraftTarget).finally(() => setAnalyzing(false));
      }
      await onChangeSource({
        source: draft.source,
        deliveryMode: draft.deliveryMode,
        playoutPriority: draft.playoutPriority,
        target: normalizedDraftTarget || null,
      });
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "Không đổi được Source.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card
      size="small"
      title="Source & Delivery Mode của Room"
      data-testid="room-source-card"
      extra={
        <Space size="small" wrap>
          <Tag color="blue" data-testid="active-source-tag">
            {SOURCE_LABELS[roomSource.source]}
          </Tag>
          <Tag data-testid="active-delivery-mode-tag">{DELIVERY_MODE_LABELS[roomSource.deliveryMode]}</Tag>
          {roomSource.playoutPriority && (
            <Tag data-testid="active-playout-priority-tag">{PLAYOUT_PRIORITY_LABELS[roomSource.playoutPriority]}</Tag>
          )}
        </Space>
      }
    >
      <Flex vertical gap="middle">
        {roomSource.target && (
          <Typography.Text type="secondary" data-testid="active-source-target">
            Đang chọn: <Typography.Text code>{roomSource.target}</Typography.Text>
          </Typography.Text>
        )}

        {roomSource.media && roomSource.media.warnings.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="Cảnh báo Media Analysis của file đang phát"
            description={roomSource.media.warnings.map((w) => `${w.kind}: ${w.detail}`).join(" · ")}
          />
        )}

        <SourceDeliverySelector
          value={draft}
          disabled={!joined || !isHost}
          lockedReason={!isHost ? "Chỉ Host đổi được Source và Delivery Mode của Room." : null}
          library={library}
          roomForecast={roomForecast}
          showPlayoutPriority={draft.source !== roomSource.source}
          onChange={setDraft}
        />

        {externalHint && (
          <Alert
            type={externalHint.status}
            showIcon
            data-testid="room-source-external-hint"
            title={externalHint.text}
          />
        )}

        <Flex justify="flex-end" align="center" gap="small" wrap>
          {submitting && <LoadingStageNote stage={analyzing ? "libraryAnalysis" : "sourceSwitching"} />}
          {isHost && hasChanges && !submitting && (
            <Typography.Text type="secondary">
              Đổi giữa chừng sẽ đưa cả phòng qua Joining và thông báo tới mọi Viewer.
            </Typography.Text>
          )}
          <Button
            type="primary"
            disabled={!joined || !isHost || !hasChanges || externalHint?.status === "error"}
            loading={submitting}
            onClick={() => void handleApply()}
            data-testid="apply-source-btn"
          >
            Áp dụng Source mới cho cả phòng
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}
