import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_HOST_GRACE_MS,
  MAJOR_EVENT_NOTICE_DURATION_SEC,
  SMALL_EVENT_NOTICE_DURATION_SEC,
  formatHostChangeNotice,
  formatInviteChangeNotice,
  formatMediaPosition,
  formatPlaybackCommandNotice,
  formatPlaybackControlNotice,
  formatPlayoutPriorityNotice,
  formatQualityCeilingNotice,
  formatRoomNoticeEvent,
  formatSourceChangeNotice,
  formatSyncPolicyNotice,
  formatWaitEndedByActorNotice,
  formatWaitFallbackNotice,
  formatWaitTimeoutNotice,
  hostGraceSecondsLeft,
  type FormattedRoomNotice,
  type RoomEventCategory,
} from "./roomNotices";

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if ((full.endsWith(".ts") || full.endsWith(".tsx")) && !full.endsWith(".test.ts")) {
      results.push(full);
    }
  }
  return results;
}

describe("roomNotices", () => {
  it("formats media positions with m:ss or h:mm:ss matching user-journey example", () => {
    expect(formatMediaPosition(0)).toBe("0:00");
    expect(formatMediaPosition(65_000)).toBe("1:05");
    expect(formatMediaPosition(3_730_000)).toBe("1:02:10");
  });

  it("formats all eight whole-room event categories with the acting user and appropriate duration", () => {
    const sourceLabels = {
      mediaFile: "Media File",
      externalUrl: "External URL",
      virtualBrowser: "Virtual Browser",
      hostScreen: "Host Screen",
    } as const;
    const deliveryLabels = {
      clientPlayback: "Client Playback",
      serverStream: "Server Stream",
    } as const;
    const syncPolicyLabels = {
      waitForAll: "Wait for All",
      degradeThenSkip: "Degrade then Skip",
      free: "Free",
    } as const;
    const controlLabels = {
      everyone: "Everyone",
      hostOnly: "Host only",
    } as const;
    const priorityLabels = {
      synchronized: "Synchronized",
      interactive: "Interactive",
    } as const;

    const events: FormattedRoomNotice[] = [
      // 1. play / pause / seek
      formatPlaybackCommandNotice({ kind: "play", positionMs: 10_000, actorName: "Minh", seq: 1, atServerMs: 1000 }),
      formatPlaybackCommandNotice({ kind: "pause", positionMs: 10_000, actorName: "Minh", seq: 2, atServerMs: 2000 }),
      formatPlaybackCommandNotice({
        kind: "seek",
        positionMs: 3_730_000,
        actorName: "Minh",
        seq: 3,
        atServerMs: 3000,
      }),
      formatRoomNoticeEvent({
        kind: "returnedToLive",
        actorName: "Minh",
        targetName: null,
        detail: "5000",
        atServerMs: 3500,
        isMajor: true,
      }),
      // 2. đổi Source
      formatSourceChangeNotice(
        {
          source: {
            source: "mediaFile",
            deliveryMode: "serverStream",
            playoutPriority: null,
            target: null,
            media: null,
          },
          seq: 1,
          anchor: { playing: false, positionMs: 0, atServerMs: 0 },
          sourceSeq: 2,
          changedBy: "Minh",
        },
        sourceLabels,
        deliveryLabels,
        4000,
      ),
      // 3. đổi Room Settings
      formatSyncPolicyNotice({ policy: "degradeThenSkip", changedBy: "Minh" }, syncPolicyLabels, 5000),
      formatWaitTimeoutNotice({ timeoutMs: 20_000, changedBy: "Minh" }, 6000),
      formatPlaybackControlNotice({ playbackControl: "hostOnly", changedBy: "Minh" }, controlLabels, 7000),
      formatPlayoutPriorityNotice({ playoutPriority: "interactive", changedBy: "Minh" }, priorityLabels, 8000),
      formatQualityCeilingNotice(
        { ceiling: { maxHeight: 720, maxFps: 30, reservedUploadMbps: 20 }, changedBy: "Minh" },
        "720p · 30 fps",
        9000,
      ),
      formatInviteChangeNotice({ changedBy: "Minh" }, 10_000),
      // 4. chuyển Host (thủ công, hết grace, admin lấy lại)
      formatHostChangeNotice(
        { newHostViewerId: "v-2", newHostDisplayName: "Lan", changedBy: "Minh", reason: "manual" },
        11_000,
      ),
      formatHostChangeNotice(
        { newHostViewerId: "v-2", newHostDisplayName: "Lan", changedBy: "Minh", reason: "graceExpired" },
        11_200,
      ),
      formatHostChangeNotice(
        { newHostViewerId: "v-1", newHostDisplayName: "Minh", changedBy: "Minh", reason: "adminReclaim" },
        11_400,
      ),
      // 5. vào / ra / Host thoát giữ grace / mời ra
      formatRoomNoticeEvent({
        kind: "viewerJoined",
        actorName: "Lan",
        targetName: null,
        detail: null,
        atServerMs: 12_000,
        isMajor: false,
      }),
      formatRoomNoticeEvent({
        kind: "viewerJoined",
        actorName: "Minh",
        targetName: null,
        detail: "hostReturned",
        atServerMs: 12_500,
        isMajor: false,
      }),
      formatRoomNoticeEvent({
        kind: "viewerLeft",
        actorName: "Lan",
        targetName: null,
        detail: null,
        atServerMs: 13_000,
        isMajor: false,
      }),
      formatRoomNoticeEvent({
        kind: "viewerLeft",
        actorName: "Minh",
        targetName: null,
        detail: "hostGrace",
        atServerMs: 13_300,
        isMajor: true,
      }),
      formatRoomNoticeEvent({
        kind: "viewerKicked",
        actorName: "Minh",
        targetName: "Chi",
        detail: null,
        atServerMs: 13_600,
        isMajor: true,
      }),
      // 6. bị Skip (cả trực tiếp lẫn Wait for All rơi về Degrade then Skip)
      formatRoomNoticeEvent({
        kind: "viewerSkipped",
        actorName: "Chi",
        targetName: null,
        detail: "lệch 1.6s",
        atServerMs: 14_000,
        isMajor: false,
      }),
      formatWaitFallbackNotice(["Chi"], 15_000),
      formatWaitEndedByActorNotice("forced", "Minh", 15_500),
      // 7. bị hạ vì server
      formatRoomNoticeEvent({
        kind: "serverDegraded",
        actorName: "Lan",
        targetName: null,
        detail: "hết upload budget",
        atServerMs: 16_000,
        isMajor: true,
      }),
      // 8. Break Request
      formatRoomNoticeEvent({
        kind: "breakRequested",
        actorName: "Lan",
        targetName: null,
        detail: "xin 2 phút",
        atServerMs: 17_000,
        isMajor: true,
      }),
      formatRoomNoticeEvent({
        kind: "breakReturned",
        actorName: "Lan",
        targetName: null,
        detail: "151000",
        atServerMs: 17_500,
        isMajor: false,
      }),
      formatRoomNoticeEvent({
        kind: "breakSteppedAway",
        actorName: "Lan",
        targetName: null,
        detail: null,
        atServerMs: 17_700,
        isMajor: false,
      }),
      formatRoomNoticeEvent({
        kind: "breakResumedEarly",
        actorName: "Minh",
        targetName: null,
        detail: null,
        atServerMs: 17_900,
        isMajor: true,
      }),
      formatRoomNoticeEvent({
        kind: "breakCancelled",
        actorName: "Minh",
        targetName: null,
        detail: null,
        atServerMs: 18_100,
        isMajor: true,
      }),
    ];

    const coveredCategories = new Set<RoomEventCategory>(events.map((e) => e.category));
    expect(coveredCategories).toEqual(
      new Set<RoomEventCategory>([
        "playbackCommand",
        "sourceChange",
        "roomSettings",
        "hostTransfer",
        "membership",
        "skip",
        "serverDegrade",
        "breakRequest",
      ]),
    );

    for (const notice of events) {
      expect(notice.text).toContain(notice.actorName);
      expect(notice.durationSec).toBe(
        notice.isMajor ? MAJOR_EVENT_NOTICE_DURATION_SEC : SMALL_EVENT_NOTICE_DURATION_SEC,
      );
    }

    const seekNotice = events.find((e) => e.id.startsWith("cmd-3-"));
    expect(seekNotice?.text).toBe("Minh đã tua tới 1:02:10");

    const endedNotice = formatRoomNoticeEvent({
      kind: "mediaEnded",
      actorName: "Hệ thống",
      targetName: null,
      detail: null,
      atServerMs: 19_000,
      isMajor: true,
    });
    expect(endedNotice.category).toBe("playbackCommand");
    expect(endedNotice.text).toContain("dừng ở cuối");
    expect(endedNotice.durationSec).toBe(MAJOR_EVENT_NOTICE_DURATION_SEC);

    expect(
      hostGraceSecondsLeft(
        {
          active: true,
          deadlineAtServerMs: 100_000 + DEFAULT_HOST_GRACE_MS,
          hostViewerId: "v-1",
          hostDisplayName: "Minh",
        },
        130_000,
      ),
    ).toBe(30);
    expect(
      hostGraceSecondsLeft(
        { active: false, deadlineAtServerMs: null, hostViewerId: null, hostDisplayName: null },
        130_000,
      ),
    ).toBe(0);
  });

  it("never uses OS notifications anywhere in web/src", () => {
    const srcDir = path.resolve(import.meta.dirname, "..");
    for (const file of collectSourceFiles(srcDir)) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/\bnew\s+Notification\s*\(/);
      expect(content).not.toMatch(/\bNotification\.requestPermission\b/);
    }
  });
});
