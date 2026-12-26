import { segmentApi, type SegmentTrack } from "~/lib/contracts";

// Trả lời của server cho một yêu cầu đoạn, đã đổi từ mã HTTP sang việc player phải làm (docs/adr/0003).
export type SegmentReply =
  | {
      kind: "segment";
      runId: string;
      index: number;
      startMs: number;
      endMs: number;
      keyframe: boolean;
      // Server mã hoá hình chậm hơn thời gian thực.
      slow: boolean;
      data: ArrayBuffer;
    }
  | { kind: "end" }
  | { kind: "replaced" }
  | { kind: "outOfWindow" }
  // Chưa có hoặc mất kết nối: xin lại, phát tiếp bằng buffer.
  | { kind: "retry" }
  | { kind: "failed"; reason: string; permanent: boolean };

export type SegmentClient = {
  at: (atMs: number, seq: number, signal: AbortSignal) => Promise<SegmentReply>;
  next: (runId: string, index: number, signal: AbortSignal) => Promise<SegmentReply>;
  // null: run không còn, hoặc chưa tải được.
  init: (runId: string, signal: AbortSignal) => Promise<ArrayBuffer | null>;
};

async function readError(response: Response): Promise<SegmentReply> {
  const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
  const reason = body?.message ?? `Server trả HTTP ${response.status}`;
  switch (response.status) {
    case 409:
      return body?.code === "run_replaced" ? { kind: "replaced" } : { kind: "failed", reason, permanent: true };
    case 410:
      return { kind: "outOfWindow" };
    case 502:
      return { kind: "failed", reason, permanent: false };
    default:
      return response.status >= 500 ? { kind: "retry" } : { kind: "failed", reason, permanent: true };
  }
}

export function createSegmentClient(root: string, track: SegmentTrack, http: typeof fetch): SegmentClient {
  const request = async (url: string, signal: AbortSignal): Promise<SegmentReply> => {
    try {
      const response = await http(url, { signal });
      if (response.status === 204) {
        return { kind: "end" };
      }
      if (!response.ok) {
        return await readError(response);
      }
      const { headers } = segmentApi;
      const number = (name: string) => Number(response.headers.get(name));
      return {
        kind: "segment",
        runId: response.headers.get(headers.runId) ?? "",
        index: number(headers.index),
        startMs: number(headers.startMs),
        endMs: number(headers.endMs),
        keyframe: response.headers.get(headers.keyframe) === "true",
        slow: response.headers.get(headers.slow) === "true",
        data: await response.arrayBuffer(),
      };
    } catch {
      return { kind: "retry" };
    }
  };
  return {
    at: (atMs, seq, signal) => request(segmentApi.at(root, track, Math.round(atMs), seq), signal),
    next: (runId, index, signal) => request(segmentApi.next(root, track, runId, index), signal),
    init: async (runId, signal) => {
      try {
        const response = await http(segmentApi.init(root, track, runId), { signal });
        return response.ok ? await response.arrayBuffer() : null;
      } catch {
        return null;
      }
    },
  };
}
