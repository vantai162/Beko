import { InputNumber } from "antd";

import { MAX_WAIT_TIMEOUT_MS, MIN_WAIT_TIMEOUT_MS } from "~/lib/sync/waitForAll";

type WaitTimeoutInputProps = { valueMs: number; onChange: (ms: number) => void; disabled?: boolean };

export function WaitTimeoutInput({ valueMs, onChange, disabled }: WaitTimeoutInputProps) {
  return (
    <InputNumber
      min={MIN_WAIT_TIMEOUT_MS / 1000}
      max={MAX_WAIT_TIMEOUT_MS / 1000}
      step={5}
      value={valueMs / 1000}
      disabled={disabled}
      onChange={(seconds) => {
        if (typeof seconds === "number") {
          onChange(Math.round(seconds) * 1000);
        }
      }}
      suffix="giây"
      style={{ width: 160 }}
      aria-label="Thời gian chờ tối đa"
    />
  );
}
