// Mốc playhead của Room (ADR 0001, docs/research/service-boundary.md). Lệnh hẹn giờ là một mốc có atServerMs ở tương lai.
export type Anchor = { positionMs: number; atServerMs: number; playing: boolean };

export function positionAtMs(anchor: Anchor, serverMs: number): number {
  return anchor.playing ? anchor.positionMs + (serverMs - anchor.atServerMs) : anchor.positionMs;
}

export function anchorAt(timeline: readonly Anchor[], serverMs: number): Anchor | undefined {
  let current: Anchor | undefined;
  for (const anchor of timeline) {
    if (anchor.atServerMs > serverMs) {
      break;
    }
    current = anchor;
  }
  return current;
}

// Lệch của Viewer: frame đang hiện so với vị trí Room tại lúc frame đó hiện. Dương: Viewer đi trước.
export function playheadErrorMs(mediaTimeMs: number, shownAtServerMs: number, anchor: Anchor): number {
  return mediaTimeMs - positionAtMs(anchor, shownAtServerMs);
}
