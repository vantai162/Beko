import { HubConnectionBuilder } from "@microsoft/signalr";
import { useEffect, useState } from "react";

import { clockSample } from "~/lib/clock";
import { api, roomHub, type ClockPong, type CoordinatorHealth } from "~/lib/contracts";
import type { ServiceStatus } from "~/modules/status/status.types";

export function useServiceStatus(now: () => number = Date.now): ServiceStatus {
  const [status, setStatus] = useState<ServiceStatus>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    const connection = new HubConnectionBuilder().withUrl(roomHub.path).build();

    const load = async () => {
      try {
        const response = await fetch(api.health);
        if (!response.ok) {
          throw new Error(`Coordinator trả HTTP ${response.status}`);
        }
        const health = (await response.json()) as CoordinatorHealth;
        await connection.start();
        const sentMs = now();
        const pong = await connection.invoke<ClockPong>(roomHub.clockPing, sentMs);
        const clock = clockSample(pong, now());
        if (!cancelled) {
          setStatus({ kind: "ready", health, clock });
        }
      } catch (error) {
        if (!cancelled) {
          setStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      void connection.stop();
    };
  }, [now]);

  return status;
}
