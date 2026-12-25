import { App, Card } from "antd";
import { useState } from "react";

import type {
  InstanceOverview,
  PlaybackControl,
  PlayoutPriority,
  RoomQualityCeiling,
  RoomSourceSpec,
  SetQualityCeilingRequest,
  SyncPolicy,
} from "~/lib/contracts";
import { RoomSettingsFields } from "~/modules/room/components/RoomSettingsFields";

type RoomSettingsCardProps = {
  syncPolicy: SyncPolicy;
  waitTimeoutMs: number;
  playbackControl: PlaybackControl;
  sourceSpec: RoomSourceSpec;
  qualityCeiling: RoomQualityCeiling;
  instanceOverview: InstanceOverview | null;
  isHost: boolean;
  onChangeSyncPolicy: (policy: SyncPolicy) => Promise<void>;
  onChangeWaitTimeout: (timeoutMs: number) => Promise<void>;
  onChangePlaybackControl: (control: PlaybackControl) => Promise<void>;
  onChangePlayoutPriority: (priority: PlayoutPriority) => Promise<void>;
  onChangeQualityCeiling: (request: SetQualityCeilingRequest) => Promise<void>;
};

export function RoomSettingsCard({
  syncPolicy,
  waitTimeoutMs,
  playbackControl,
  sourceSpec,
  qualityCeiling,
  instanceOverview,
  isHost,
  onChangeSyncPolicy,
  onChangeWaitTimeout,
  onChangePlaybackControl,
  onChangePlayoutPriority,
  onChangeQualityCeiling,
}: RoomSettingsCardProps) {
  const { message } = App.useApp();
  const [applyingCeiling, setApplyingCeiling] = useState(false);

  const maxUploadInput = instanceOverview
    ? Math.max(
        qualityCeiling.reservedUploadMbps,
        instanceOverview.usage.remainingUploadMbps + qualityCeiling.reservedUploadMbps,
      )
    : undefined;

  const handleCeilingApply = async (next: RoomQualityCeiling) => {
    setApplyingCeiling(true);
    try {
      await onChangeQualityCeiling({
        maxHeight: next.maxHeight,
        maxFps: next.maxFps,
        reservedUploadMbps: next.reservedUploadMbps,
      });
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "Không đổi được Quality Ceiling.");
    } finally {
      setApplyingCeiling(false);
    }
  };

  return (
    <Card size="small" title="Room Settings" data-testid="room-settings-card">
      <RoomSettingsFields
        source={sourceSpec.source}
        syncPolicy={syncPolicy}
        waitTimeoutMs={waitTimeoutMs}
        playbackControl={playbackControl}
        playoutPriority={sourceSpec.playoutPriority}
        ceiling={qualityCeiling}
        instanceCeiling={instanceOverview?.ceiling ?? null}
        maxUploadInput={maxUploadInput}
        canEdit={isHost}
        requiresApplyCeiling
        applyingCeiling={applyingCeiling}
        onSyncPolicyChange={(policy) =>
          void onChangeSyncPolicy(policy).catch(() => void message.error("Không đổi được Sync Policy"))
        }
        onWaitTimeoutChange={(ms) =>
          void onChangeWaitTimeout(ms).catch(() => void message.error("Không đổi được thời gian chờ"))
        }
        onPlaybackControlChange={(control) =>
          void onChangePlaybackControl(control).catch(() => void message.error("Không đổi được Playback Control"))
        }
        onPlayoutPriorityChange={(priority) =>
          void onChangePlayoutPriority(priority).catch(() => void message.error("Không đổi được Playout Priority"))
        }
        onCeilingApply={handleCeilingApply}
      />
    </Card>
  );
}
