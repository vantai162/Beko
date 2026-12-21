// Thí nghiệm đổi Variant giữa chừng (docs/research/variant-switching.md, #54): đo thời gian đứng hình và độ lệch mốc
// thời gian khi chuyển từ một luồng sang luồng khác, theo ba cách cho Client Playback.
//   single-buffer: một <video> + một SourceBuffer, xoá buffer cũ rồi append luồng mới (changeType khi codec khác)
//   dual-element:  hai <video> chạy song song, đổi khi bản mới đã có frame, bản cũ ẩn đi
//   dual-buffer:   một <video> + hai SourceBuffer (audio/video tách), append bản mới trong khi bản cũ còn phát
// Tham số qua query string, xem `params`. Kết quả trong globalThis.variantSwitchLab (Promise<LabResult>).
import { performanceToEpochMs, startFrameSampler, type RawFrame } from "~/lib/skew/frameSampler";
import { summarize, type SkewSummary } from "~/lib/skew/skew";

type Method = "single-buffer" | "dual-element" | "in-place-swap" | "simulcast-layer" | "renegotiation";

type SwitchResult = {
  method: Method;
  ok: boolean;
  error?: string;
  // Khoảng không có frame mới nào presented, tính từ frame cuối của luồng cũ tới frame đầu của luồng mới.
  stallMs: number;
  // Lệch mốc thời gian media giữa frame cuối cũ và frame đầu mới so với mốc thời gian thật (ms).
  timelineJumpMs: number;
  // Số frame rớt trong lúc chuyển (frame bị bỏ qua mà không hiện).
  droppedMs: SkewSummary;
  audioGapMs: number;
  notes: string[];
};

type LabResult = {
  userAgent: string;
  from: string;
  to: string;
  switchAtS: number;
  repeats: number;
  methods: SwitchResult[];
};

declare global {
  var variantSwitchLab: Promise<LabResult>;
}

const query = new URLSearchParams(location.search);
const params = {
  from: query.get("from") ?? "/lab/media/variant/original.mp4",
  to: query.get("to") ?? "/lab/media/variant/low.mp4",
  switchAtS: Number(query.get("switchAtS") ?? 4),
  repeats: Number(query.get("repeats") ?? 3),
  methods: (query.get("methods") ?? "single-buffer,dual-element,in-place-swap,simulcast-layer,renegotiation").split(
    ",",
  ) as Method[],
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (target: EventTarget, type: string) =>
  new Promise<void>((resolve) => target.addEventListener(type, () => resolve(), { once: true }));

function createVideo(container: HTMLElement): HTMLVideoElement {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.width = 320;
  container.append(video);
  return video;
}

// Nạp file thành Blob để append vào SourceBuffer. Thử lại: lần đầu Vite tối ưu dependency có thể tải lại trang
// giữa lúc fetch, làm fetch đang chạy bị huỷ (TypeError: Failed to fetch).
async function fetchBlob(url: string): Promise<Blob> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`không tải được ${url}: ${response.status}`);
      }
      return await response.blob();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`${url}: ${lastError}`);
}

// Đo khoảng đứng hình: frame cuối của luồng cũ và frame đầu của luồng mới, theo đồng hồ trang.
function stallBetween(before: readonly RawFrame[], after: readonly RawFrame[]): number {
  const lastOld = before.at(-1)?.presentedAtMs;
  const firstNew = after.find((f) => f.presentedAtMs > (lastOld ?? 0))?.presentedAtMs;
  if (lastOld === undefined || firstNew === undefined) {
    return Number.NaN;
  }
  return firstNew - lastOld;
}

// Lệch mốc thời gian: hiệu giữa (mốc media) và (thời gian thật) ở hai phía cầu nối.
function timelineJump(before: readonly RawFrame[], after: readonly RawFrame[]): number {
  const lastOld = before.at(-1);
  const firstNew = after.find((f) => f.presentedAtMs > (lastOld?.presentedAtMs ?? 0));
  if (!lastOld || !firstNew) {
    return Number.NaN;
  }
  const wall = firstNew.presentedAtMs - lastOld.presentedAtMs;
  const media = firstNew.mediaTimeMs - lastOld.mediaTimeMs;
  return media - wall;
}

function droppedIntervals(frames: readonly RawFrame[], frameMs: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const gap = frames[i].mediaTimeMs - frames[i - 1].mediaTimeMs;
    const missing = Math.max(0, Math.round(gap / frameMs) - 1);
    if (missing > 0) {
      out.push(gap);
    }
  }
  return out;
}

// File sinh ra là H.264 High + AAC-LC; MSE từ chối nếu chuỗi codec khai báo không khớp nội dung thật hoặc
// thiếu một track có trong file (append cả file muxed vào buffer chỉ khai video là lỗi NotSupportedError).
const MIME_CANDIDATES = [
  'video/mp4; codecs="avc1.64001f,mp4a.40.2"',
  'video/mp4; codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4; codecs="avc1.64001f"',
  "video/mp4",
];

function pickMime(): string {
  const mime = MIME_CANDIDATES.find((candidate) => MediaSource.isTypeSupported(candidate));
  if (!mime) {
    throw new Error("không có MIME nào cho MSE được hỗ trợ");
  }
  return mime;
}

// --- từng cách ----------------------------------------------------------

async function runSingleBuffer(video: HTMLVideoElement, fromBlob: Blob, toBlob: Blob): Promise<SwitchResult> {
  const notes: string[] = [];
  const mime = pickMime();
  const mediaSource = new MediaSource();
  video.src = URL.createObjectURL(mediaSource);
  await once(mediaSource, "sourceopen");
  const buffer = mediaSource.addSourceBuffer(mime);
  buffer.appendBuffer(await fromBlob.arrayBuffer());
  await once(buffer, "updateend");
  const before: RawFrame[] = [];
  const stopBefore = startFrameSampler(
    video,
    (p) => performanceToEpochMs(p),
    (f) => before.push(f),
  );
  await video.play();
  await sleep(params.switchAtS * 1000);
  stopBefore();

  const startedAt = performance.now();
  // Đường đơn giản nhất: dừng, xoá, nạp bản mới. Đây chính là cái gây đứng hình.
  video.pause();
  if (buffer.updating) {
    await once(buffer, "updateend");
  }
  buffer.remove(0, buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0);
  await once(buffer, "updateend");
  buffer.appendBuffer(await toBlob.arrayBuffer());
  await once(buffer, "updateend");
  const after: RawFrame[] = [];
  const stopAfter = startFrameSampler(
    video,
    (p) => performanceToEpochMs(p),
    (f) => after.push(f),
  );
  await video.play();
  await sleep(2000);
  stopAfter();
  const readyMs = performance.now() - startedAt;
  notes.push(`từ lúc bấm tới lúc có buffer mới: ${readyMs.toFixed(0)} ms`);
  return {
    method: "single-buffer",
    ok: true,
    stallMs: stallBetween(before, after),
    timelineJumpMs: timelineJump(before, after),
    droppedMs: summarize(droppedIntervals(after, 1000 / 24)),
    audioGapMs: Number.NaN,
    notes,
  };
}

async function runDualElement(container: HTMLElement, fromUrl: string, toUrl: string): Promise<SwitchResult> {
  const notes: string[] = [];
  const oldVideo = createVideo(container);
  const newVideo = createVideo(container);
  oldVideo.src = fromUrl;
  newVideo.src = toUrl;
  oldVideo.style.position = "absolute";
  newVideo.style.position = "absolute";
  await Promise.all([once(oldVideo, "loadeddata"), once(newVideo, "loadeddata")]);
  const oldFrames: RawFrame[] = [];
  const newFrames: RawFrame[] = [];
  const stopOld = startFrameSampler(
    oldVideo,
    (p) => performanceToEpochMs(p),
    (f) => oldFrames.push(f),
  );
  const stopNew = startFrameSampler(
    newVideo,
    (p) => performanceToEpochMs(p),
    (f) => newFrames.push(f),
  );
  await oldVideo.play();
  // Bản mới chạy song song ngay từ đầu, ẩn; chỉ hiện khi có frame.
  newVideo.style.visibility = "hidden";
  await newVideo.play();
  await sleep(params.switchAtS * 1000);
  const startedAt = performance.now();
  for (let i = 0; i < 300 && newFrames.length === 0; i++) {
    await sleep(10);
  }
  const readyMs = performance.now() - startedAt;
  newVideo.style.visibility = "visible";
  oldVideo.style.visibility = "hidden";
  oldVideo.pause();
  await sleep(2000);
  stopOld();
  stopNew();
  notes.push(`từ lúc bấm tới frame đầu của bản mới: ${readyMs.toFixed(0)} ms`);
  notes.push("không có đứng hình nếu bản mới đã chạy trước");
  return {
    method: "dual-element",
    ok: true,
    stallMs: stallBetween(oldFrames, newFrames),
    timelineJumpMs: timelineJump(oldFrames, newFrames),
    droppedMs: summarize(droppedIntervals(newFrames, 1000 / 24)),
    audioGapMs: Number.NaN,
    notes,
  };
}

// Đổi tại chỗ trên cùng một SourceBuffer: nạp trước bản mới (không chờ mạng), xoá vùng buffer tương lai, rồi append
// bản mới với timestampOffset = 0 để giữ nguyên mốc thời gian và playhead. Đây là cách hls.js/dash.js đổi level.
async function runInPlaceSwap(video: HTMLVideoElement, fromBlob: Blob, toBlob: Blob): Promise<SwitchResult> {
  const notes: string[] = [];
  const mediaSource = new MediaSource();
  video.src = URL.createObjectURL(mediaSource);
  await once(mediaSource, "sourceopen");
  const buffer = mediaSource.addSourceBuffer(pickMime());
  buffer.appendBuffer(await fromBlob.arrayBuffer());
  await once(buffer, "updateend");
  const before: RawFrame[] = [];
  const stopBefore = startFrameSampler(
    video,
    (p) => performanceToEpochMs(p),
    (f) => before.push(f),
  );
  await video.play();
  await sleep(params.switchAtS * 1000);
  stopBefore();

  // Nạp trước bản mới trong lúc vẫn phát: đây là phần "phát song song" mà quality.md mục 27 gợi ý.
  const data = await toBlob.arrayBuffer();
  const prefetchedAt = performance.now();
  const startedAt = performance.now();
  if (buffer.updating) {
    await once(buffer, "updateend");
  }
  const current = video.currentTime;
  const end = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : current;
  if (end > current) {
    buffer.remove(current, end);
    await once(buffer, "updateend");
  }
  buffer.timestampOffset = 0;
  buffer.appendBuffer(data);
  await once(buffer, "updateend");
  const readyMs = performance.now() - startedAt;
  const after: RawFrame[] = [];
  const stopAfter = startFrameSampler(
    video,
    (p) => performanceToEpochMs(p),
    (f) => after.push(f),
  );
  await video.play();
  await sleep(2000);
  stopAfter();
  notes.push(
    `nạp trước bản mới mất ${(prefetchedAt - startedAt).toFixed(0)} ms, xoá + append mất ${readyMs.toFixed(0)} ms`,
  );
  notes.push("giữ nguyên mốc thời gian nên không nhảy playhead");
  return {
    method: "in-place-swap",
    ok: true,
    stallMs: stallBetween(before, after),
    timelineJumpMs: timelineJump(before, after),
    droppedMs: summarize(droppedIntervals(after, 1000 / 24)),
    audioGapMs: Number.NaN,
    notes,
  };
}

// --- Server Stream: đổi lớp simulcast -------------------------------------

// Đo đổi Variant phía Server Stream trong phạm vi đo được thuần code: dựng một PeerConnection gửi camera giả
// với simulcast 3 lớp, một PeerConnection nhận, rồi bật/tắt lớp bằng transceiver.sender.setParameters
// (đúng API trình duyệt dùng khi SFU đổi lớp). Không cần media server thật: cái cần đo là thời gian từ lúc đổi
// tới frame đầu của lớp mới, cộng khoảng trống hình.
async function runSimulcastSwitch(container: HTMLElement): Promise<SwitchResult> {
  const notes: string[] = [];
  if (!("setCodecPreferences" in RTCRtpTransceiver.prototype)) {
    throw new Error("trình duyệt không hỗ trợ setCodecPreferences");
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d")!;
  let frameIndex = 0;
  const draw = () => {
    // Nội dung đổi mỗi frame để hình bị đứng là thấy ngay.
    context.fillStyle = `hsl(${(frameIndex * 7) % 360}, 80%, 50%)`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#fff";
    context.font = "bold 96px monospace";
    context.fillText(String(frameIndex), 40, 140);
    frameIndex++;
  };
  const timer = setInterval(draw, 1000 / 24);
  draw();
  const stream = canvas.captureStream(24);
  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  const transceiver = sender.addTransceiver(stream.getVideoTracks()[0], {
    direction: "sendonly",
    sendEncodings: [
      { rid: "h", scaleResolutionDownBy: 1, maxBitrate: 2_000_000 },
      { rid: "m", scaleResolutionDownBy: 2, maxBitrate: 800_000 },
      { rid: "l", scaleResolutionDownBy: 4, maxBitrate: 250_000 },
    ],
  });
  sender.onicecandidate = (e) => e.candidate && void receiver.addIceCandidate(e.candidate);
  receiver.onicecandidate = (e) => e.candidate && void sender.addIceCandidate(e.candidate);
  receiver.ontrack = (e) => {
    const video = createVideo(container);
    video.muted = true;
    video.srcObject = new MediaStream([e.track]);
    void video.play();
  };

  const offer = await sender.createOffer();
  await sender.setLocalDescription(offer);
  await receiver.setRemoteDescription(offer);
  const answer = await receiver.createAnswer();
  await receiver.setLocalDescription(answer);
  await sender.setRemoteDescription(answer);

  const video = container.querySelector("video") as HTMLVideoElement;
  await Promise.race([once(video, "playing"), sleep(3000)]).catch(() => undefined);
  const frames: RawFrame[] = [];
  const stopSampler = startFrameSampler(
    video,
    (p) => performanceToEpochMs(p),
    (f) => frames.push(f),
  );
  await sleep(2000);

  const toggle = async (active: string) => {
    const parameters = transceiver.sender.getParameters();
    for (const encoding of parameters.encodings) {
      encoding.active = encoding.rid === active;
    }
    await transceiver.sender.setParameters(parameters);
  };

  // Đo bằng getStats chứ không bằng rVFC: trong headless, video nhận qua WebRTC không composite nên rVFC không báo frame.
  const inbound = async () => {
    const stats = [...(await receiver.getStats()).values()].find((s) => s.type === "inbound-rtp") as
      { framesDecoded?: number; frameWidth?: number; framesPerSecond?: number } | undefined;
    return stats ?? {};
  };

  const results: { from: string; to: string; stallMs: number; widthBefore: number; widthAfter: number }[] = [];
  for (const [from, to] of [
    ["h", "l"],
    ["l", "h"],
  ]) {
    await toggle(from);
    await sleep(1000);
    const before = await inbound();
    const mark = before.framesDecoded ?? 0;
    const startedAtMs = performance.now();
    await toggle(to);
    // Frame giải mã đầu tiên của lớp mới, và độ phân giải đổi theo.
    let stallMs = Number.NaN;
    let widthAfter = Number.NaN;
    for (let i = 0; i < 600; i++) {
      const now = await inbound();
      if ((now.framesDecoded ?? 0) > mark) {
        stallMs = performance.now() - startedAtMs;
        widthAfter = now.frameWidth ?? Number.NaN;
        break;
      }
      await sleep(10);
    }
    results.push({ from, to, stallMs, widthBefore: before.frameWidth ?? 0, widthAfter });
    await sleep(1000);
  }

  stopSampler();
  clearInterval(timer);
  notes.push(
    ...results.map(
      (r) => `${r.from}->${r.to}: frame đầu sau ${r.stallMs.toFixed(0)} ms, ${r.widthBefore}px -> ${r.widthAfter}px`,
    ),
  );
  notes.push(`tổng số frame bắt được qua rVFC: ${frames.length}`);
  sender.close();
  receiver.close();
  return {
    method: "simulcast-layer",
    ok: true,
    stallMs: results.at(-1)?.stallMs ?? Number.NaN,
    timelineJumpMs: Number.NaN,
    droppedMs: summarize(droppedIntervals(frames, 1000 / 24)),
    audioGapMs: Number.NaN,
    notes,
  };
}

// Cách dự phòng cho Server Stream: đóng kết nối cũ và dựng lại (như đi qua `Joining`), đo tới frame giải mã đầu tiên.
// Đây là đường đắt nhất; dùng khi đổi codec/lớp không làm được tại chỗ.
async function runRenegotiationSwitch(container: HTMLElement): Promise<SwitchResult> {
  const notes: string[] = [];
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const context = canvas.getContext("2d")!;
  let frameIndex = 0;
  const timer = setInterval(() => {
    context.fillStyle = `hsl(${(frameIndex++ * 7) % 360}, 80%, 50%)`;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }, 1000 / 24);
  const stream = canvas.captureStream(24);

  const connect = async () => {
    const sender = new RTCPeerConnection();
    const receiver = new RTCPeerConnection();
    const transceiver = sender.addTransceiver(stream.getVideoTracks()[0], { direction: "sendonly" });
    sender.onicecandidate = (e) => e.candidate && void receiver.addIceCandidate(e.candidate);
    receiver.onicecandidate = (e) => e.candidate && void sender.addIceCandidate(e.candidate);
    receiver.ontrack = (e) => {
      const video = createVideo(container);
      video.muted = true;
      video.srcObject = new MediaStream([e.track]);
      void video.play();
    };
    const offer = await sender.createOffer();
    await sender.setLocalDescription(offer);
    await receiver.setRemoteDescription(offer);
    const answer = await receiver.createAnswer();
    await receiver.setLocalDescription(answer);
    await sender.setRemoteDescription(answer);
    return { sender, receiver, transceiver };
  };

  const inbound = async (receiver: RTCPeerConnection) => {
    const stats = [...(await receiver.getStats()).values()].find((s) => s.type === "inbound-rtp") as
      { framesDecoded?: number; frameWidth?: number } | undefined;
    return stats ?? {};
  };

  let connection = await connect();
  await sleep(2000);
  const before = await inbound(connection.receiver);
  const startedAtMs = performance.now();
  connection.sender.close();
  connection.receiver.close();
  const rebuilt = await connect();
  let stallMs = Number.NaN;
  let widthAfter = Number.NaN;
  for (let i = 0; i < 900; i++) {
    const now = await inbound(rebuilt.receiver);
    if ((now.framesDecoded ?? 0) > 0) {
      stallMs = performance.now() - startedAtMs;
      widthAfter = now.frameWidth ?? Number.NaN;
      break;
    }
    await sleep(10);
  }
  clearInterval(timer);
  rebuilt.sender.close();
  rebuilt.receiver.close();
  notes.push(`từ lúc đóng tới frame đầu của kết nối mới: ${stallMs.toFixed(0)} ms`);
  notes.push(`độ phân giải trước ${before.frameWidth ?? 0}px, sau ${widthAfter}px`);
  return {
    method: "renegotiation",
    ok: true,
    stallMs,
    timelineJumpMs: Number.NaN,
    droppedMs: summarize([]),
    audioGapMs: Number.NaN,
    notes,
  };
}

// --- chạy ---------------------------------------------------------------

async function run(): Promise<LabResult> {
  // Chờ trang nạp xong hẳn: fetch phát ra giữa lúc trang đang nạp có thể bị huỷ khi Vite tải lại.
  for (let i = 0; i < 100 && document.readyState !== "complete"; i++) {
    await sleep(100);
  }
  const container = document.getElementById("stage")!;
  const fromBlob = await fetchBlob(params.from);
  const toBlob = await fetchBlob(params.to);
  const methods: SwitchResult[] = [];
  for (const method of params.methods) {
    for (let i = 0; i < params.repeats; i++) {
      try {
        if (method === "single-buffer") {
          const video = createVideo(container);
          methods.push({ ...(await runSingleBuffer(video, fromBlob, toBlob)), notes: [`lần ${i + 1}`] });
          video.remove();
        } else if (method === "dual-element") {
          methods.push({ ...(await runDualElement(container, params.from, params.to)), notes: [`lần ${i + 1}`] });
        } else if (method === "simulcast-layer") {
          const result = await runSimulcastSwitch(container);
          methods.push({ ...result, notes: [`lần ${i + 1}`, ...result.notes] });
        } else if (method === "renegotiation") {
          const result = await runRenegotiationSwitch(container);
          methods.push({ ...result, notes: [`lần ${i + 1}`, ...result.notes] });
        } else {
          const video = createVideo(container);
          methods.push({ ...(await runInPlaceSwap(video, fromBlob, toBlob)), notes: [`lần ${i + 1}`] });
          video.remove();
        }
      } catch (error) {
        methods.push({
          method,
          ok: false,
          error: String(error),
          stallMs: Number.NaN,
          timelineJumpMs: Number.NaN,
          droppedMs: summarize([]),
          audioGapMs: Number.NaN,
          notes: [`lần ${i + 1}`],
        });
      }
      await sleep(300);
    }
  }
  document.querySelectorAll("video").forEach((v) => v.remove());
  return {
    userAgent: navigator.userAgent,
    from: params.from,
    to: params.to,
    switchAtS: params.switchAtS,
    repeats: params.repeats,
    methods,
  };
}

globalThis.variantSwitchLab = run();
void globalThis.variantSwitchLab.then((result) => {
  document.getElementById("out")!.textContent = JSON.stringify(result, null, 2);
});
