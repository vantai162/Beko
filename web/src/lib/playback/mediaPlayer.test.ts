import { describe, expect, it } from "vitest";
import { videoFailure } from "~/lib/playback/mediaPlayer";

const answering = (ok: boolean) => () => Promise.resolve(new Response(null, { status: ok ? 200 : 404 }));
const offline = () => Promise.reject(new TypeError("mất mạng"));

describe("lỗi của thẻ video", () => {
  it.each([
    ["dữ liệu hỏng giữa chừng", 3, "/api/playback/t/file", offline, true],
    ["không nhận định dạng dù file tải được", 4, "/api/playback/t/file", answering(true), "maybe"],
    ["ticket đã chết", 4, "/api/playback/t/file", answering(false), false],
    ["không tới được server", 4, "/api/playback/t/file", offline, false],
    ["MSE", 4, "blob:x", offline, true],
    ["mạng đứt khi đang tải", 2, "/api/playback/t/file", answering(true), false],
  ])("%s", async (_, code, src, http, decode) => {
    expect(await videoFailure({ code }, src, http)).toEqual({ reason: null, decode });
  });
});
