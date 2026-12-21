import { Alert, Button, Flex, InputNumber, Space, Typography } from "antd";
import { useState } from "react";

import type { InstanceOverview } from "~/lib/contracts";
import { tabularNums } from "~/shared/theme/tokens";

export type UploadBudgetCardProps = {
  overview: InstanceOverview;
  canEdit: boolean;
  onSetOverride: (mbps: number | null) => Promise<boolean>;
  onRecordMeasurement: (mbps: number) => Promise<boolean>;
};

const formatMs = (ms: number | null) =>
  ms === null ? "không rõ" : new Date(ms).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });

export function UploadBudgetCard({ overview, canEdit, onSetOverride, onRecordMeasurement }: UploadBudgetCardProps) {
  const [overrideInput, setOverrideInput] = useState<number | null>(null);
  const [measuredInput, setMeasuredInput] = useState<number | null>(null);
  const { uploadBudget, usage, budgetDegrade } = overview;
  const sourceLabel = uploadBudget.source === "measured" ? "đo on-demand" : "khai/env";
  const exhausted = usage.usedUploadMbps >= uploadBudget.effectiveMbps - 1e-9;

  return (
    <Flex vertical gap="small">
      <Typography.Text style={tabularNums} data-testid="effective-upload-budget">
        Đang dùng {usage.usedUploadMbps.toFixed(1)} / {uploadBudget.effectiveMbps.toFixed(1)} Mbit/s · nguồn:{" "}
        {sourceLabel}
      </Typography.Text>
      <Typography.Text type="secondary" style={tabularNums}>
        Khai/env: {uploadBudget.declaredMbps.toFixed(1)} Mbit/s · đo gần nhất:{" "}
        {uploadBudget.measuredMbps === null ? "chưa có" : `${uploadBudget.measuredMbps.toFixed(1)} Mbit/s`} (
        {formatMs(uploadBudget.measuredAtMs)})
      </Typography.Text>

      {exhausted && (
        <Alert
          type="warning"
          showIcon
          data-testid="upload-budget-exhausted"
          title={
            budgetDegrade.degrade ? `Ngân sách upload đã hết · ${budgetDegrade.reason}` : "Ngân sách upload đã hết"
          }
          description={
            budgetDegrade.degrade
              ? budgetDegrade.message
              : "Viewer không bị bắt chờ: người đến sau dùng Variant nhẹ hơn đang chạy, hoặc Degrade then Skip lo, kèm lý do server quá tải."
          }
        />
      )}

      {canEdit ? (
        <Space wrap>
          <InputNumber
            min={1}
            step={5}
            value={overrideInput}
            onChange={setOverrideInput}
            placeholder="Override Mbit/s"
            suffix="Mbit/s"
            aria-label="Admin override upload Mbps"
          />
          <Button
            size="small"
            type="primary"
            disabled={overrideInput === null || overrideInput <= 0}
            onClick={() => {
              const mbps = overrideInput;
              if (mbps !== null && mbps > 0) {
                void onSetOverride(mbps);
              }
            }}
          >
            Khai/ghi đè
          </Button>
          <Button size="small" disabled={uploadBudget.overrideMbps === null} onClick={() => void onSetOverride(null)}>
            Xoá override
          </Button>
        </Space>
      ) : (
        <Typography.Text type="secondary">Cần quyền admin đã nhớ để đổi ngân sách upload.</Typography.Text>
      )}

      <Typography.Text type="secondary">
        Tự đo bằng <Typography.Text code>scripts/upload-probe.mjs</Typography.Text> từ máy khác qua internet, 3 lần ≥5
        giây, lấy kết quả nhỏ nhất (docs/research/self-host-network.md).
      </Typography.Text>
      {canEdit && (
        <Space wrap>
          <InputNumber
            min={1}
            step={5}
            value={measuredInput}
            onChange={setMeasuredInput}
            placeholder="Kết quả đo Mbit/s"
            suffix="Mbit/s"
            aria-label="Measured upload Mbps"
          />
          <Button
            size="small"
            disabled={measuredInput === null || measuredInput <= 0}
            onClick={() => {
              const mbps = measuredInput;
              if (mbps !== null && mbps > 0) {
                void onRecordMeasurement(mbps);
              }
            }}
          >
            Lưu kết quả đo
          </Button>
        </Space>
      )}
    </Flex>
  );
}
