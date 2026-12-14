import { Alert, Button, Card, Flex, Layout, Space, Typography } from "antd";
import { Link } from "react-router";

import { AwayReturnBreadcrumb } from "~/modules/player/components/AwayReturnBreadcrumb";
import { AwaySettingsCard } from "~/modules/player/components/AwaySettingsCard";
import { AwayStatusBar } from "~/modules/player/components/AwayStatusBar";
import { useAwayViewerSession } from "~/modules/player/player.hooks";

export function AwayPlayerWorkspace() {
  const {
    model,
    videoRef,
    settingsSectionRef,
    selectPreset,
    selectAwayMode,
    setFeatureEnabled,
    setDontRemindOnReturn,
    openSettingsFromBreadcrumb,
    startPlayback,
    toggleLocalMute,
    togglePictureInPicture,
  } = useAwayViewerSession();

  const activeVariantLabel =
    model.activePreset.variants.find((v) => v.id === model.machine.activeVariantId)?.label ??
    model.activePreset.selectedVariant.label;

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Content>
        <Flex vertical gap="middle" style={{ maxWidth: 820, margin: "0 auto", padding: 24 }}>
          <Flex justify="space-between" align="center" wrap gap="small">
            <Flex vertical gap={2}>
              <Typography.Text strong type="secondary">
                BEKO · AWAY &amp; HIDDEN TAB
              </Typography.Text>
              <Typography.Title level={3} style={{ margin: 0 }}>
                Chế độ ẩn tab (Away) &amp; Picture-in-Picture
              </Typography.Title>
            </Flex>
            <Link to="/">
              <Button>Về trang chủ</Button>
            </Link>
          </Flex>

          <AwayReturnBreadcrumb
            visible={model.coordination.showReturnBreadcrumb}
            onDisableFeature={() => setFeatureEnabled(false)}
            onOpenSettings={openSettingsFromBreadcrumb}
            onDontRemind={() => setDontRemindOnReturn(true)}
          />

          <Card size="small">
            <Flex vertical gap="small">
              <video
                ref={videoRef}
                playsInline
                data-testid="away-video"
                style={{ width: "100%", maxHeight: 340, display: "block" }}
              />
              {model.playbackError && <Alert type="error" showIcon title={model.playbackError} />}
              <Space wrap>
                <Button type="primary" onClick={() => void startPlayback()} data-testid="away-play-btn">
                  {model.isPlaying ? "Đang phát (âm thanh giữ)" : "Bắt đầu phát"}
                </Button>
                <Button onClick={toggleLocalMute} data-testid="away-mute-btn">
                  {model.isLocallyMuted ? "Bật lại tiếng" : "Tắt tiếng (Gain = 0)"}
                </Button>
                <Button
                  onClick={() => void togglePictureInPicture()}
                  disabled={!model.pipSupported}
                  data-testid="away-pip-btn"
                >
                  {model.machine.inPictureInPicture ? "Thoát Picture-in-Picture" : "Bật Picture-in-Picture"}
                </Button>
              </Space>
              <Typography.Text type="secondary">
                Phần này xử lý tín hiệu ẩn tab, PiP, Drift Worker và Viewer Settings phía Web; khi `#8`/`#32` bổ sung
                RoomHub và Media Server, trạng thái `Away` sẽ nối thẳng vào `ReportPlayerState` và bộ đếm `Wait for
                All`.
              </Typography.Text>
            </Flex>
          </Card>

          <AwayStatusBar
            machine={model.machine}
            coordination={model.coordination}
            telemetry={model.telemetry}
            activeVariantLabel={activeVariantLabel}
          />

          <div ref={settingsSectionRef}>
            <AwaySettingsCard
              presets={model.presets}
              activePreset={model.activePreset}
              preferences={model.preferences}
              options={model.options}
              plan={model.plan}
              onSelectPreset={selectPreset}
              onSelectMode={selectAwayMode}
              onToggleFeature={setFeatureEnabled}
              onToggleDontRemind={setDontRemindOnReturn}
            />
          </div>
        </Flex>
      </Layout.Content>
    </Layout>
  );
}
