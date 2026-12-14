// Muxer WebM (VP8 + Opus) thuần TypeScript từ WebCodecs để tạo file thử có GOP cố định (ví dụ 1 s và 8 s), thời
// lượng hữu hạn và bảng Cues cho phép HTTP Range seek mà không cần ffmpeg cài sẵn trên máy chạy lab.

export type MuxVideoChunk = {
  data: Uint8Array;
  timestampMs: number;
  isKey: boolean;
};

export type MuxAudioChunk = {
  data: Uint8Array;
  timestampMs: number;
};

export type WebmMuxOptions = {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  videoChunks: readonly MuxVideoChunk[];
  audioChunks?: readonly MuxAudioChunk[];
  sampleRate?: number;
  channels?: number;
  forMse?: boolean;
};

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function encodeVintLength(len: number): Uint8Array {
  for (let width = 1; width <= 8; width++) {
    const max = 2 ** (7 * width) - 2;
    if (len <= max) {
      const out = new Uint8Array(width);
      let v = len;
      for (let i = width - 1; i >= 0; i--) {
        out[i] = v & 0xff;
        v = Math.floor(v / 256);
      }
      out[0] |= 1 << (8 - width);
      return out;
    }
  }
  throw new Error(`EBML size too large: ${len}`);
}

function encodeTrackVint(num: number): Uint8Array {
  return encodeVintLength(num);
}

function ebmlIdBytes(id: number): Uint8Array {
  if (id <= 0xff) return new Uint8Array([id]);
  if (id <= 0xffff) return new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return new Uint8Array([(id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]);
  return new Uint8Array([(id >>> 24) & 0xff, (id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]);
}

function element(id: number, payload: Uint8Array): Uint8Array {
  return concatBytes([ebmlIdBytes(id), encodeVintLength(payload.byteLength), payload]);
}

function uintBytes(val: number): Uint8Array {
  if (val === 0) return new Uint8Array([0]);
  const bytes: number[] = [];
  let v = val;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return new Uint8Array(bytes);
}

function uintElement(id: number, val: number): Uint8Array {
  return element(id, uintBytes(val));
}

function fixedUint64Element(id: number, val: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigUint64(0, BigInt(val));
  return element(id, new Uint8Array(buf));
}

function float64Element(id: number, val: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, val);
  return element(id, new Uint8Array(buf));
}

function asciiElement(id: number, text: string): Uint8Array {
  return element(id, new TextEncoder().encode(text));
}

function opusHead(sampleRate: number, channels: number, preSkip = 312): Uint8Array {
  const buf = new ArrayBuffer(19);
  const view = new DataView(buf);
  const magic = new TextEncoder().encode("OpusHead");
  new Uint8Array(buf).set(magic, 0);
  view.setUint8(8, 1);
  view.setUint8(9, channels);
  view.setUint16(10, preSkip, true);
  view.setUint32(12, sampleRate, true);
  view.setInt16(16, 0, true);
  view.setUint8(18, 0);
  return new Uint8Array(buf);
}

function simpleBlock(trackNumber: number, relativeTimeMs: number, isKey: boolean, frameData: Uint8Array): Uint8Array {
  const track = encodeTrackVint(trackNumber);
  const header = new Uint8Array(3);
  const view = new DataView(header.buffer);
  view.setInt16(0, relativeTimeMs);
  header[2] = isKey ? 0x80 : 0x00;
  return element(0xa3, concatBytes([track, header, frameData]));
}

export function muxWebm(opts: WebmMuxOptions): Uint8Array {
  const hasAudio = (opts.audioChunks?.length ?? 0) > 0;
  const sampleRate = opts.sampleRate ?? 48000;
  const channels = opts.channels ?? 1;

  const ebmlHeader = element(
    0x1a45dfa3,
    concatBytes([
      uintElement(0x4286, 1),
      uintElement(0x42f7, 1),
      uintElement(0x42f2, 4),
      uintElement(0x42f3, 8),
      asciiElement(0x4282, "webm"),
      uintElement(0x4287, 4),
      uintElement(0x4285, 2),
    ]),
  );

  const info = element(
    0x1549a966,
    concatBytes([
      uintElement(0x2ad7b1, 1_000_000),
      asciiElement(0x4d80, "beko-lab"),
      asciiElement(0x5741, "beko-lab"),
      float64Element(0x4489, opts.durationMs),
    ]),
  );

  const videoTrack = element(
    0xae,
    concatBytes([
      uintElement(0xd7, 1),
      uintElement(0x73c5, 1),
      uintElement(0x83, 1),
      asciiElement(0x86, "V_VP8"),
      uintElement(0x23e383, Math.round(1_000_000_000 / opts.fps)),
      element(0xe0, concatBytes([uintElement(0xb0, opts.width), uintElement(0xba, opts.height)])),
    ]),
  );

  const trackEntries = [videoTrack];
  if (hasAudio) {
    trackEntries.push(
      element(
        0xae,
        concatBytes([
          uintElement(0xd7, 2),
          uintElement(0x73c5, 2),
          uintElement(0x83, 2),
          asciiElement(0x86, "A_OPUS"),
          element(0x63a2, opusHead(sampleRate, channels)),
          uintElement(0x56aa, 6_500_000),
          uintElement(0x56bb, 80_000_000),
          element(0xe1, concatBytes([float64Element(0xb5, sampleRate), uintElement(0x9f, channels)])),
        ]),
      ),
    );
  }
  const tracks = element(0x1654ae6b, concatBytes(trackEntries));

  type Combined = { track: number; ts: number; isKey: boolean; data: Uint8Array };
  const merged: Combined[] = [
    ...opts.videoChunks.map((c) => ({ track: 1, ts: Math.round(c.timestampMs), isKey: c.isKey, data: c.data })),
    ...(opts.audioChunks ?? []).map((c) => ({
      track: 2,
      ts: Math.round(c.timestampMs),
      isKey: true,
      data: c.data,
    })),
  ].sort((a, b) => a.ts - b.ts || a.track - b.track);

  const clustersData: { timeMs: number; keyVideo: boolean; bytes: Uint8Array }[] = [];
  let currentStartMs = 0;
  let currentBlocks: Uint8Array[] = [];
  let currentHasKey = false;

  const flushCluster = () => {
    if (currentBlocks.length === 0) return;
    const clusterBytes = element(0x1f43b675, concatBytes([uintElement(0xe7, currentStartMs), ...currentBlocks]));
    clustersData.push({ timeMs: currentStartMs, keyVideo: currentHasKey, bytes: clusterBytes });
    currentBlocks = [];
    currentHasKey = false;
  };

  for (const item of merged) {
    const startNew =
      currentBlocks.length === 0 ||
      (item.track === 1 && item.isKey && item.ts > currentStartMs) ||
      item.ts - currentStartMs >= 30_000;
    if (startNew && currentBlocks.length > 0) {
      flushCluster();
    }
    if (currentBlocks.length === 0) {
      currentStartMs = item.ts;
    }
    if (item.track === 1 && item.isKey) {
      currentHasKey = true;
    }
    currentBlocks.push(simpleBlock(item.track, item.ts - currentStartMs, item.isKey, item.data));
  }
  flushCluster();

  if (opts.forMse) {
    const segmentPayload = concatBytes([info, tracks, ...clustersData.map((c) => c.bytes)]);
    return concatBytes([ebmlHeader, element(0x18538067, segmentPayload)]);
  }

  // SeekHead kích thước cố định để chèn offset của Cues ngay đầu Segment.
  const buildSeekHead = (cuesOffset: number) =>
    element(
      0x114d9b74,
      concatBytes([
        element(0x4dbb, concatBytes([element(0x53ab, ebmlIdBytes(0x1549a966)), fixedUint64Element(0x53ac, 0)])),
        element(0x4dbb, concatBytes([element(0x53ab, ebmlIdBytes(0x1654ae6b)), fixedUint64Element(0x53ac, 0)])),
        element(
          0x4dbb,
          concatBytes([element(0x53ab, ebmlIdBytes(0x1c53bb6b)), fixedUint64Element(0x53ac, cuesOffset)]),
        ),
      ]),
    );

  const placeholderSeekHead = buildSeekHead(0);
  const infoOffset = placeholderSeekHead.byteLength;
  const tracksOffset = infoOffset + info.byteLength;
  let cursor = tracksOffset + tracks.byteLength;

  const cuePoints: Uint8Array[] = [];
  for (const c of clustersData) {
    if (c.keyVideo) {
      cuePoints.push(
        element(
          0xbb,
          concatBytes([
            uintElement(0xb3, c.timeMs),
            element(0xb7, concatBytes([uintElement(0xf7, 1), uintElement(0xf1, cursor)])),
          ]),
        ),
      );
    }
    cursor += c.bytes.byteLength;
  }
  const cues = element(0x1c53bb6b, concatBytes(cuePoints));
  const cuesOffset = cursor;

  const realSeekHead = element(
    0x114d9b74,
    concatBytes([
      element(0x4dbb, concatBytes([element(0x53ab, ebmlIdBytes(0x1549a966)), fixedUint64Element(0x53ac, infoOffset)])),
      element(
        0x4dbb,
        concatBytes([element(0x53ab, ebmlIdBytes(0x1654ae6b)), fixedUint64Element(0x53ac, tracksOffset)]),
      ),
      element(0x4dbb, concatBytes([element(0x53ab, ebmlIdBytes(0x1c53bb6b)), fixedUint64Element(0x53ac, cuesOffset)])),
    ]),
  );

  const segmentPayload = concatBytes([realSeekHead, info, tracks, ...clustersData.map((c) => c.bytes), cues]);
  return concatBytes([ebmlHeader, element(0x18538067, segmentPayload)]);
}

export async function generateTestWebm(options: {
  durationS: number;
  fps: number;
  gopS: number;
  withAudio: boolean;
  forMse?: boolean;
  width?: number;
  height?: number;
}): Promise<Uint8Array> {
  const width = options.width ?? 320;
  const height = options.height ?? 180;
  const totalFrames = Math.round(options.durationS * options.fps);
  const gopFrames = Math.max(1, Math.round(options.gopS * options.fps));

  const videoChunks: MuxVideoChunk[] = [];
  const videoEncoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      videoChunks.push({
        data,
        timestampMs: chunk.timestamp / 1000,
        isKey: chunk.type === "key",
      });
    },
    error: (err) => {
      throw err;
    },
  });
  videoEncoder.configure({
    codec: "vp8",
    width,
    height,
    bitrate: 350_000,
    framerate: options.fps,
  });

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d")!;
  for (let i = 0; i < totalFrames; i++) {
    const tMs = Math.round((i * 1000) / options.fps);
    ctx.fillStyle = i % 2 === 0 ? "#102030" : "#162a3e";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#52c41a";
    ctx.fillRect((i * 11) % (width - 28), 24, 28, 28);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 20px monospace";
    ctx.fillText(`F:${i} ${(tMs / 1000).toFixed(2)}s`, 16, 110);
    const frame = new VideoFrame(canvas, { timestamp: i * Math.round(1_000_000 / options.fps) });
    videoEncoder.encode(frame, { keyFrame: i % gopFrames === 0 });
    frame.close();
  }
  await videoEncoder.flush();
  videoEncoder.close();

  const audioChunks: MuxAudioChunk[] = [];
  if (options.withAudio) {
    const sampleRate = 48000;
    const chunkFrames = 960; // 20 ms Opus frame
    const totalAudioFrames = Math.round(options.durationS * sampleRate);
    const audioEncoder = new AudioEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        audioChunks.push({ data, timestampMs: chunk.timestamp / 1000 });
      },
      error: (err) => {
        throw err;
      },
    });
    audioEncoder.configure({
      codec: "opus",
      sampleRate,
      numberOfChannels: 1,
      bitrate: 64_000,
    });

    for (let offset = 0; offset < totalAudioFrames; offset += chunkFrames) {
      const count = Math.min(chunkFrames, totalAudioFrames - offset);
      const pcm = new Float32Array(count);
      for (let j = 0; j < count; j++) {
        pcm[j] = 0.2 * Math.sin((2 * Math.PI * 220 * (offset + j)) / sampleRate);
      }
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate,
        numberOfFrames: count,
        numberOfChannels: 1,
        timestamp: Math.round((offset * 1_000_000) / sampleRate),
        data: pcm,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }

  return muxWebm({
    width,
    height,
    fps: options.fps,
    durationMs: options.durationS * 1000,
    videoChunks,
    audioChunks,
    forMse: options.forMse,
  });
}
