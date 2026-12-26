import { describe, expect, it } from "vitest";
import { createSegmentClient } from "~/lib/playback/segmentClient";

const signal = new AbortController().signal;
const clientReturning = (response: () => Response) =>
  createSegmentClient("/api/playback/t", "audio", () => Promise.resolve(response()));

describe("segment client", () => {
  it("đọc vị trí của đoạn từ header và xin đúng đường dẫn", async () => {
    let url = "";
    const client = createSegmentClient("/api/playback/t", "audio", (input) => {
      url = input as string;
      return Promise.resolve(
        new Response(new Uint8Array([1, 2]), {
          headers: {
            "Beko-Run-Id": "r1",
            "Beko-Segment": "4",
            "Beko-Start-Ms": "5000",
            "Beko-End-Ms": "6000",
            "Beko-Keyframe": "true",
            "Beko-Encode-Slow": "true",
          },
        }),
      );
    });

    const reply = await client.at(5000.4, 7, signal);

    expect(url).toBe("/api/playback/t/audio/segment?atMs=5000&seq=7");
    expect(reply).toMatchObject({
      kind: "segment",
      runId: "r1",
      index: 4,
      startMs: 5000,
      endMs: 6000,
      keyframe: true,
      slow: true,
    });
  });

  it.each([
    [409, "run_replaced", { kind: "replaced" }],
    [409, "file_changed", { kind: "failed", permanent: true }],
    [410, "out_of_window", { kind: "outOfWindow" }],
    [404, "ticket_revoked", { kind: "failed", permanent: true }],
    [502, "timeline_mismatch", { kind: "failed", permanent: false }],
    [503, "segment_pending", { kind: "retry" }],
    [503, "media_server_unavailable", { kind: "retry" }],
  ])("HTTP %i %s", async (status, code, expected) => {
    const client = clientReturning(() => Response.json({ code, message: "lý do" }, { status }));
    expect(await client.next("r1", 1, signal)).toMatchObject(expected);
  });

  it("204 là hết track, mất mạng là thử lại", async () => {
    expect(await clientReturning(() => new Response(null, { status: 204 })).next("r1", 1, signal)).toEqual({
      kind: "end",
    });
    const offline = createSegmentClient("/x", "video", () => Promise.reject(new TypeError("mất mạng")));
    expect(await offline.at(0, 1, signal)).toEqual({ kind: "retry" });
    expect(await offline.init("r1", signal)).toBeNull();
  });
});
