import type { ClockSample } from "~/lib/clock";
import type { CoordinatorHealth } from "~/lib/contracts";

export type ServiceStatus =
  | { kind: "loading" }
  | { kind: "ready"; health: CoordinatorHealth; clock: ClockSample }
  | { kind: "error"; message: string };
