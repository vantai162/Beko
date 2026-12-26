import type { SegmentClient, SegmentReply } from "~/lib/playback/segmentClient";

// Nạp một track (hình hoặc tiếng) vào SourceBuffer: chọn đoạn kế tiếp, giữ buffer trong khoảng, xử lý 409/410/hết quota.
// Không chạm tới DOM: SourceBuffer, HTTP, vị trí phát và đồng hồ đều được truyền vào.

// Lựa chọn (docs/research/media-delivery.md, Named constant); tự giảm khi hết quota.
export const BUFFER_AHEAD_MS = 30_000;
export const BUFFER_BEHIND_MS = 10_000;
export const BUFFER_AHEAD_MIN_MS = 5_000;
// Lựa chọn: đủ nhỏ để không hụt buffer 5 s, đủ lớn để không tốn CPU.
export const FEED_POLL_MS = 250;
export const FEED_RETRY_MS = 1_000;
// RunRetryMs của media server là 5 s: chờ hơn một chút để lần sau gặp run mới.
export const FAILED_RUN_RETRY_MS = 6_000;
export const FAILED_RUN_ATTEMPTS = 3;
// Lệnh seek nhảy tới sau điểm nạp trước một chút (lead của preroll): vẫn tính là đang nạp đúng chỗ.
export const SEEK_SLACK_MS = 2_000;
// Xoá từng cụm thay vì mỗi giây một lần.
const EVICT_STEP_MS = 5_000;
// Mốc trong header làm tròn tới ms: xoá chừa ra để không chạm vào keyframe còn cần, vì trình duyệt xoá luôn cả GOP của nó.
const REMOVE_MARGIN_MS = 10;
// Phần buffer cũ còn phải phát tới lúc lệnh seek có hiệu lực: bằng lead lớn nhất của lệnh.
const OLD_BUFFER_KEEP_MS = 3_000;

export type TrackSink = {
  // Reject bằng QuotaExceededError khi trình duyệt hết chỗ.
  append: (data: ArrayBuffer) => Promise<void>;
  remove: (fromMs: number, toMs: number) => Promise<void>;
  // Trước khi nạp init của run khác.
  reset: () => void;
};

export type TrackFeederOptions = {
  client: SegmentClient;
  sink: TrackSink;
  // Vị trí thẻ video đang phát, và vị trí sắp phát (khác nhau trong lúc chờ lệnh seek có hiệu lực).
  currentMs: () => number;
  focusMs: () => number;
  sleep: (ms: number) => Promise<void>;
  onOutOfWindow: () => void;
  onEnd: () => void;
  // Chỗ xin không có dữ liệu, xem gapEndMs.
  onGap: () => void;
  // decode: trình duyệt từ chối dữ liệu, khác với server không gửi được.
  onError: (reason: string, decode: boolean) => void;
  onSlow: (slow: boolean) => void;
};

export type TrackFeeder = {
  seekTo: (positionMs: number, seq: number) => void;
  covers: (positionMs: number) => boolean;
  // Đã nạp đủ để phát ngay từ chỗ này. covers đúng cả ở mép buffer, nơi chưa có gì để phát.
  buffered: (positionMs: number) => boolean;
  // focusMs vừa đổi: xét lại ngay thay vì ngủ hết nhịp.
  wake: () => void;
  // Chỗ này nằm trước dữ liệu đầu tiên của track (track vào muộn, đoạn hỏng): dữ liệu bắt đầu từ đâu. null: không có chỗ trống.
  gapEndMs: (positionMs: number) => number | null;
  ended: () => boolean;
  stop: () => void;
};

// currentTime tính bằng giây: 1003 ms đọc lại thành 1002,9999 ms.
const ROUNDING_MS = 1;

const isQuotaExceeded = (error: unknown) => error instanceof Error && error.name === "QuotaExceededError";

export function createTrackFeeder(options: TrackFeederOptions): TrackFeeder {
  const { client, sink } = options;
  let stopped = false;
  let ended = false;
  let seq = 0;
  // Khác null: phải tìm đoạn theo thời gian; null: xin tiếp theo số thứ tự.
  let target: number | null = null;
  let run: { id: string; next: number } | null = null;
  let covered = { fromMs: 0, toMs: 0 };
  // Đoạn đầu tiên trong phần đang phủ.
  let firstMs = 0;
  // Keyframe trong phần đang phủ, chỗ duy nhất được cắt buffer.
  let keyframes: number[] = [];
  // Còn buffer của chỗ cũ nằm ngoài phần đang phủ.
  let leftovers = false;
  let aheadMs = BUFFER_AHEAD_MS;
  let failures = 0;
  let abort = new AbortController();
  let wake: () => void = () => undefined;

  const covers = (positionMs: number) => {
    const elsewhere = target !== null && (target < covered.fromMs || target > covered.toMs);
    return elsewhere
      ? positionMs >= target! && positionMs <= target! + SEEK_SLACK_MS
      : positionMs >= covered.fromMs && (ended || positionMs <= covered.toMs + SEEK_SLACK_MS);
  };

  // Lệnh seek tới giữa lúc chờ thì thôi chờ: lead 500 ms của lệnh là để tải, không phải để ngủ.
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      void options.sleep(ms).then(resolve);
    });

  const evict = async () => {
    const currentMs = options.currentMs();
    // Xoá sau endOfStream() làm MediaSource mở lại và phim không bao giờ kết thúc.
    if (ended || currentMs < covered.fromMs || currentMs > covered.toMs) {
      return;
    }
    if (leftovers) {
      leftovers = false;
      await sink.remove(0, covered.fromMs - REMOVE_MARGIN_MS);
      await sink.remove(covered.toMs + REMOVE_MARGIN_MS, Infinity);
    }
    const cut = keyframes.findLast((startMs) => startMs <= currentMs - BUFFER_BEHIND_MS);
    if (cut !== undefined && cut - covered.fromMs >= EVICT_STEP_MS) {
      await sink.remove(0, cut - REMOVE_MARGIN_MS);
      covered = { ...covered, fromMs: cut };
      keyframes = keyframes.filter((startMs) => startMs >= cut);
    }
  };

  // Hết quota: bỏ hẳn phần đã xem, hoặc phần cũ không còn kịp phát trước khi nhảy sang chỗ mới.
  const makeRoom = async () => {
    aheadMs = Math.max(BUFFER_AHEAD_MIN_MS, aheadMs / 2);
    const currentMs = options.currentMs();
    if (currentMs >= covered.fromMs && currentMs <= covered.toMs) {
      const cut = keyframes.findLast((startMs) => startMs <= currentMs);
      if (cut !== undefined && cut > covered.fromMs) {
        await sink.remove(0, cut - REMOVE_MARGIN_MS);
        covered = { ...covered, fromMs: cut };
        keyframes = keyframes.filter((startMs) => startMs >= cut);
      }
      return;
    }
    const keepUntilMs = currentMs + OLD_BUFFER_KEEP_MS;
    if (currentMs > covered.toMs) {
      await sink.remove(keepUntilMs, Infinity);
    } else if (keepUntilMs < covered.fromMs) {
      await sink.remove(keepUntilMs, covered.fromMs - REMOVE_MARGIN_MS);
    }
  };

  // false: đã có lệnh seek khác trong lúc chờ chỗ.
  const append = async (data: ArrayBuffer, isCurrent: () => boolean): Promise<boolean> => {
    while (isCurrent()) {
      try {
        await sink.append(data);
        return true;
      } catch (error) {
        if (!isQuotaExceeded(error)) {
          throw error;
        }
        await makeRoom();
        await pause(FEED_POLL_MS);
      }
    }
    return false;
  };

  const take = async (reply: Extract<SegmentReply, { kind: "segment" }>, isCurrent: () => boolean) => {
    const requested = target;
    if (run?.id !== reply.runId) {
      const init = await client.init(reply.runId, abort.signal);
      if (!isCurrent()) {
        return;
      }
      if (init === null) {
        target ??= covered.toMs;
        await pause(FEED_POLL_MS);
        return;
      }
      sink.reset();
      run = null;
      if (!(await append(init, isCurrent))) {
        return;
      }
    }
    if (!(await append(reply.data, isCurrent))) {
      // Init đã nạp nhưng đoạn thì chưa: lần sau nạp lại init cho chắc.
      run = null;
      return;
    }
    failures = 0;
    // Lệnh seek có thể tới lúc đang append: phần vừa nạp vẫn được ghi nhận, nhưng chỗ cần tìm là của lệnh mới.
    run = { id: reply.runId, next: reply.index + 1 };
    const continues = reply.startMs >= covered.fromMs && reply.startMs <= covered.toMs && covered.toMs > covered.fromMs;
    if (requested !== null && !continues) {
      leftovers = covered.toMs > covered.fromMs;
      // Track vào muộn hơn chỗ xin (file không có gì sớm hơn) vẫn tính là phủ từ chỗ xin.
      covered = { fromMs: Math.min(reply.startMs, requested), toMs: reply.endMs };
      firstMs = reply.startMs;
      keyframes = [];
    } else {
      covered = { ...covered, toMs: reply.endMs };
      keyframes = keyframes.filter((startMs) => startMs < reply.startMs);
    }
    if (reply.keyframe) {
      keyframes.push(reply.startMs);
    }
    if (isCurrent()) {
      target = null;
      if (requested !== null && requested < firstMs) {
        options.onGap();
      }
    }
  };

  const step = async () => {
    const { signal } = abort;
    const isCurrent = () => !stopped && !signal.aborted;
    if (target === null) {
      await evict();
      if (!isCurrent()) {
        return;
      }
      if (ended || run === null || covered.toMs - options.focusMs() >= aheadMs) {
        await pause(FEED_POLL_MS);
        return;
      }
    }
    const reply =
      target === null ? await client.next(run!.id, run!.next, signal) : await client.at(target, seq, signal);
    if (!isCurrent()) {
      return;
    }
    switch (reply.kind) {
      case "segment":
        options.onSlow(reply.slow);
        await take(reply, isCurrent);
        break;
      case "end":
        if (target !== null) {
          covered = { fromMs: target, toMs: target };
          target = null;
        }
        ended = true;
        options.onEnd();
        break;
      case "replaced":
        // Run mới của cùng chỗ (media server restart): nối tiếp ngay sau phần đã có.
        target = Math.max(covered.toMs, options.focusMs());
        break;
      case "outOfWindow":
        options.onOutOfWindow();
        await pause(FEED_RETRY_MS);
        if (isCurrent()) {
          target = options.focusMs();
        }
        break;
      case "retry":
        await pause(FEED_RETRY_MS);
        break;
      case "failed":
        failures++;
        if (reply.permanent || failures >= FAILED_RUN_ATTEMPTS) {
          stopped = true;
          options.onError(reply.reason, false);
          return;
        }
        await pause(FAILED_RUN_RETRY_MS);
        break;
    }
  };

  const loop = async () => {
    try {
      while (!stopped) {
        await step();
      }
    } catch (error) {
      // SourceBuffer từ chối dữ liệu; sau stop() thì chỉ là buffer đã bị gỡ.
      if (!stopped) {
        stopped = true;
        options.onError(error instanceof Error ? error.message : String(error), true);
      }
    }
  };

  let started = false;
  return {
    seekTo: (positionMs, nextSeq) => {
      abort.abort();
      abort = new AbortController();
      wake();
      target = positionMs;
      seq = nextSeq;
      ended = false;
      if (!started) {
        started = true;
        void loop();
      }
    },
    covers,
    buffered: (positionMs) =>
      target === null && covers(positionMs) && (ended || positionMs + BUFFER_AHEAD_MIN_MS <= covered.toMs),
    wake: () => wake(),
    gapEndMs: (positionMs) => (positionMs >= covered.fromMs && positionMs < firstMs - ROUNDING_MS ? firstMs : null),
    ended: () => ended,
    stop: () => {
      stopped = true;
      abort.abort();
      wake();
    },
  };
}
