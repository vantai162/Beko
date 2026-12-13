// Thí nghiệm có Skew cố ý biết trước (docs/research/skew-measurement.md): nhiều <video> cùng một file trong một trang,
// Viewer i bắt đầu chậm hơn reference đúng delays[i] ms trên timeline phim, cả trang dùng chung một đồng hồ. Sai số
// của phép đo = Skew đo được − delays[i]. Tham số qua query string, xem `params` bên dưới.
import { performanceToEpochMs, startFrameSampler, type RawFrame } from "~/lib/skew/frameSampler";
import { interpolatedSkewMs, matchedFrameSkewMs, sampleEvery, summarize, type SkewSummary } from "~/lib/skew/skew";

type ViewerResult = {
  delayFrames: number;
  delayMs: number;
  frames: number;
  missedFrames: number;
  matchedError: SkewSummary;
  sparseError: SkewSummary;
};

type LabResult = {
  userAgent: string;
  video: string;
  fps: number;
  durationS: number;
  sparseIntervalMs: number;
  vsyncMs: number;
  displayMinusSubmitMs: SkewSummary;
  timeOriginMinusDateNowMs: SkewSummary;
  viewers: ViewerResult[];
};

declare global {
  var skewLab: Promise<LabResult>;
}

// Chrome bắt đầu phát từ đầu một frame, nên độ trễ cố ý tính bằng số frame mới biết chính xác giá trị thật.
const query = new URLSearchParams(location.search);
const params = {
  video: query.get("video") ?? "/lab/media/testsrc-24fps.mp4",
  fps: Number(query.get("fps") ?? 24),
  delayFrames: (query.get("delayFrames") ?? "0,1,2,3,6,12").split(",").map(Number),
  startS: Number(query.get("startS") ?? 2),
  warmupS: Number(query.get("warmupS") ?? 2),
  durationS: Number(query.get("durationS") ?? 10),
  sparseIntervalMs: Number(query.get("sparseMs") ?? 100),
};
const frameMs = 1000 / params.fps;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (target: EventTarget, type: string) =>
  new Promise<void>((resolve) => target.addEventListener(type, () => resolve(), { once: true }));

function createVideo(container: HTMLElement): HTMLVideoElement {
  const video = document.createElement("video");
  video.src = params.video;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.width = 320;
  container.append(video);
  return video;
}

async function measureVsyncMs(frames: number): Promise<number> {
  const stamps: number[] = [];
  for (let i = 0; i < frames; i++) {
    stamps.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)));
  }
  return summarize(stamps.slice(1).map((t, i) => t - stamps[i])).p50;
}

// Frame của phim không được báo: khoảng cách mediaTime giữa hai callback lớn hơn 1,5 frame.
function missedFrames(frames: readonly RawFrame[]): number {
  return frames
    .slice(1)
    .reduce((sum, f, i) => sum + Math.max(0, Math.round((f.mediaTimeMs - frames[i].mediaTimeMs) / frameMs) - 1), 0);
}

// Một lượt: reference và một Viewer chậm đúng delayFrames frame, cùng bắt đầu phát trong một task.
async function measurePair(videos: readonly HTMLVideoElement[], delayFrames: number) {
  await Promise.all(videos.map((v) => (v.readyState >= 4 ? Promise.resolve() : once(v, "canplaythrough"))));
  // Seek vào giữa frame để hai bên cùng phần lẻ, lệch nhau đúng delayFrames frame.
  const positions = [params.startS, params.startS - (delayFrames * frameMs) / 1000].map((p) => p + frameMs / 2000);
  await Promise.all(
    videos.map((v, i) => {
      const seeked = once(v, "seeked");
      v.currentTime = positions[i];
      return seeked;
    }),
  );

  const frames: RawFrame[][] = [[], []];
  const stops = videos.map((v, i) =>
    startFrameSampler(
      v,
      (p) => performanceToEpochMs(p),
      (f) => frames[i].push(f),
    ),
  );
  const startedAtMs = performanceToEpochMs(performance.now());
  for (const v of videos) {
    void v.play();
  }
  await sleep((params.warmupS + params.durationS) * 1000);
  for (const stop of stops) {
    stop();
  }
  for (const v of videos) {
    v.pause();
  }

  const [reference, other] = frames.map((list) =>
    list.filter((f) => f.presentedAtMs >= startedAtMs + params.warmupS * 1000),
  );
  const delayMs = delayFrames * frameMs;
  const error = (skews: number[]) => summarize(skews.map((s) => s - delayMs));
  return {
    reference,
    result: {
      delayFrames,
      delayMs,
      frames: other.length,
      missedFrames: missedFrames(reference) + missedFrames(other),
      matchedError: error(matchedFrameSkewMs(reference, other)),
      sparseError: error(interpolatedSkewMs(reference, sampleEvery(other, params.sparseIntervalMs))),
    },
  };
}

async function run(): Promise<LabResult> {
  const container = document.getElementById("viewers")!;
  // Dùng lại hai phần tử video cho mọi lượt: tạo và xoá phần tử mỗi lượt làm Chrome có cửa sổ ngừng báo frame xen kẽ.
  const videos = [createVideo(container), createVideo(container)];
  const clockDiffs: number[] = [];
  const clockTimer = setInterval(() => clockDiffs.push(performance.timeOrigin + performance.now() - Date.now()), 100);
  const vsyncMs = await measureVsyncMs(120);

  const viewers: ViewerResult[] = [];
  const displayMinusSubmit: number[] = [];
  for (const delayFrames of params.delayFrames) {
    const { reference, result } = await measurePair(videos, delayFrames);
    viewers.push(result);
    displayMinusSubmit.push(...reference.map((f) => f.presentedAtMs - f.submittedAtMs));
  }
  clearInterval(clockTimer);

  return {
    userAgent: navigator.userAgent,
    video: params.video,
    fps: params.fps,
    durationS: params.durationS,
    sparseIntervalMs: params.sparseIntervalMs,
    vsyncMs,
    displayMinusSubmitMs: summarize(displayMinusSubmit),
    timeOriginMinusDateNowMs: summarize(clockDiffs),
    viewers,
  };
}

globalThis.skewLab = run();
void globalThis.skewLab.then((result) => {
  document.getElementById("out")!.textContent = JSON.stringify(result, null, 2);
});
