import { Alert, Button, Card, Collapse, Flex, Input, List, Space, Tag, Tooltip, Typography } from "antd";
import { useState } from "react";

import type { FormattedRoomNotice } from "~/lib/roomNotices";

type RoomNoticeBarProps = {
  latestNotice: FormattedRoomNotice | null;
  notices: readonly FormattedRoomNotice[];
  disabled: boolean;
  disabledReason: string | null;
  onRequestBreak: (note?: string) => Promise<void>;
};

// Breadcrumb sự kiện gần nhất cho cả Room kèm Break Request (user-journey.md mục 2, 3).
export function RoomNoticeBar({ latestNotice, notices, disabled, disabledReason, onRequestBreak }: RoomNoticeBarProps) {
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  const sendBreak = async () => {
    setSending(true);
    try {
      await onRequestBreak(note.trim() || undefined);
      setNote("");
    } finally {
      setSending(false);
    }
  };

  return (
    <Card size="small" data-testid="room-notice-bar">
      <Flex vertical gap="small">
        <Flex justify="space-between" align="center" wrap gap="small">
          <Flex align="center" gap="small" wrap>
            <Tag color={latestNotice?.severity === "warning" ? "warning" : "blue"}>Diễn biến Room</Tag>
            {latestNotice ? (
              <Typography.Text strong data-testid="latest-room-notice">
                {latestNotice.text}
              </Typography.Text>
            ) : (
              <Typography.Text type="secondary" data-testid="latest-room-notice">
                Chưa có sự kiện mới trong Room.
              </Typography.Text>
            )}
          </Flex>

          <Tooltip title={disabled ? disabledReason : "Báo cả phòng bạn xin tạm nghỉ"}>
            <Space.Compact size="small">
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onPressEnter={() => void sendBreak()}
                placeholder="Lý do xin nghỉ (tuỳ chọn)"
                maxLength={80}
                disabled={disabled || sending}
                style={{ width: 180 }}
                data-testid="break-request-note-input"
              />
              <Button
                disabled={disabled}
                loading={sending}
                onClick={() => void sendBreak()}
                data-testid="break-request-btn"
              >
                Xin nghỉ (Break Request)
              </Button>
            </Space.Compact>
          </Tooltip>
        </Flex>

        {notices.length > 1 && (
          <Collapse
            size="small"
            ghost
            items={[
              {
                key: "history",
                label: `Nhật ký sự kiện (${notices.length})`,
                children: (
                  <List
                    size="small"
                    dataSource={[...notices]}
                    renderItem={(item) => (
                      <List.Item data-testid="room-notice-history-item">
                        <Alert
                          type={item.severity === "warning" ? "warning" : "info"}
                          showIcon
                          title={item.text}
                          style={{ width: "100%" }}
                        />
                      </List.Item>
                    )}
                  />
                ),
              },
            ]}
          />
        )}
      </Flex>
    </Card>
  );
}
