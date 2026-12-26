# Beko

A self-hosted watch party for small groups (4–5 people) whose point is that every Viewer sees the same frame at the same
moment, so nobody's reaction spoils a scene for the others. Voice and text chat live elsewhere (Discord, Meet, Teams).

## Language

### Rooms and people

**Room**:
One watch session: a group of Viewers watching one Source together under one Sync Policy.
_Avoid_: Party, channel, session

**Host**:
The Viewer who created the Room and controls its Source and settings. The Host watches through the same synchronized
path as everyone else and gets no head start.
_Avoid_: Streamer, owner, broadcaster

**Viewer**:
Anyone in a Room watching the Source, the Host included.
_Avoid_: Client, user, peer, subscriber

### What is watched

**Source**:
The content a Room watches. A Source is one of: Media File, External URL, Virtual Browser, Host Screen.
_Avoid_: Stream, feed, input

**Media File**:
A video file (e.g. MP4) that the self-hosted instance can read.
_Avoid_: Upload, asset

**External URL**:
A video hosted by a third party (e.g. YouTube) that each Viewer loads from that third party.
_Avoid_: Link, embed

**Virtual Browser**:
A browser running on the server that the Room watches and can interact with.
_Avoid_: Remote browser, cloud browser

**Host Screen**:
A tab or screen captured from the Host's own machine.
_Avoid_: Screen share, livestream

### How the Source reaches Viewers

**Delivery Mode**:
The path a Source takes to reach Viewers: Client Playback or Server Stream. Fixed by the Source, except for a Media File
where the Host chooses.
_Avoid_: Transport, method

**Client Playback**:
Each Viewer loads and plays the media itself; the server only coordinates where everyone's playhead is.
_Avoid_: Local playback, sync-only

**Server Stream**:
The media server encodes the Source once and streams it to every Viewer, who then render it with Synchronized Playout.
_Avoid_: Livestream, broadcast

### Quality and settings

**Variant**:
One version of a Source that a Viewer can receive, described by its real specs (resolution, frame rate, dynamic
range, audio codec and channels), never by vague labels like "high" or "low". Variants are derived from the original
file, not taken from a fixed ladder, and each Viewer may receive a different one.
_Avoid_: Rendition, quality level, profile, ladder

**Original**:
The Variant that keeps the file's picture and sound unchanged. Beko promises to keep the Original, frame rate
included, and when it cannot, to say what changed and why.
_Avoid_: Source quality, raw

**Playback Method**:
How a Variant reaches a Viewer: Direct Play (the file as is), Remux (same picture and sound, new container) or
Transcode (picture or sound re-encoded; may be the sound alone).
_Avoid_: Direct Stream (easily confused with Server Stream)

**Encode Slot**:
Permission for one live Transcode of the picture. Viewers of a Room who watch the same Variant share one slot; copying the
picture or re-encoding only the sound needs none. When none is left, a Viewer may watch a Variant that is already running.
_Avoid_: Encoder instance, transcode session

**Media Analysis**:
What Beko learns about a Media File when it is added: its true frame rate (constant, variable, telecined), codecs,
HDR, audio tracks and subtitles, and warnings about what will be costly to play.
_Avoid_: Probe, scan, metadata

**Viewer Settings**:
The choices each Viewer makes for themselves: Variant (or Auto), audio, audio track, subtitles, what happens when they
are Away, and whether they may be temporarily degraded when lagging. Remembered by their browser, never overridden by
the Host.
_Avoid_: Stream settings, preferences

**Room Settings**:
The choices the Host makes for a whole Room: Sync Policy, Playback Control, Playout Priority and Quality Ceiling.
_Avoid_: Room config, host settings

**Quality Ceiling**:
The upper bound on the Variants offered in a Room, set by the self-hosted instance and narrowed by the Host, because
the server's upload and encoding power are shared. It limits what Viewers may pick; it never forces a Viewer up or
down.
_Avoid_: Quality lock, cap

### Synchronization

**Synchronized Playout**:
Every Viewer renders the same frame at the same wall-clock moment, deliberately trading extra end-to-end delay for
agreement between Viewers.
_Avoid_: Live streaming, low-latency streaming

**Skew**:
The difference in time between two Viewers showing the same frame. The quantity the product exists to minimize.
_Avoid_: Lag, desync, latency (latency is the end-to-end delay, a different quantity)

**Perceived Skew**:
The difference in time between two Viewers actually seeing or hearing the same moment, after each Viewer's own screen
and speaker or headphone delay. What spoils a scene; known but not targeted, since it depends on each Viewer's devices.
_Avoid_: Real skew, ear skew

**Playout Priority**:
Room setting for a live Source (Virtual Browser, Host Screen) that trades Skew against end-to-end delay: Synchronized
(Skew first, delay unbounded) or Interactive (delay first, Skew only reported).
_Avoid_: Latency mode, sync mode

**Sync Policy**:
The rule, chosen per Room, for what happens when a Viewer cannot keep up (e.g. everyone waits for them, or they lose
quality and then jump ahead).
_Avoid_: Sync mode, catch-up mode

**Wait for All**:
Sync Policy where the whole Room slows or pauses until a Lagging Viewer catches up, for at most a set time; after that
the Room moves on and that Viewer alone falls back to Degrade then Skip.

**Wait**:
One episode of Wait for All: the Room is paused for one or more Lagging Viewers until they are In sync again, they
withdraw themselves, someone allowed by Playback Control forces the Room on, or the deadline set when it began passes.
_Avoid_: Buffering pause, hold

**Degrade then Skip**:
Sync Policy where a Lagging Viewer first drops to lower quality, then jumps forward; the Room never waits for them.

**Free**:
Sync Policy that enforces nothing and only reports Skew; the baseline every other policy is measured against.

**Drift**:
Skew that grows over time between Viewers who started aligned.
_Avoid_: Desync

**Drift Correction**:
The continuous, small adjustments (playing slightly faster or slower, or a short jump) that pull a Viewer back into
sync. Runs under every Sync Policy except Free; a Sync Policy only steps in once Drift Correction cannot cope.
_Avoid_: Resync, catch-up

**Playback Control**:
Room setting for who may play, pause, seek and change the Source: Host Only or Everyone.

**In sync**:
The state of a Viewer whose own playhead is close enough to the Room's that no correction they could notice is needed.
_Avoid_: Synced, aligned

**Correcting**:
The state of a Viewer whose playhead has drifted out of In sync and whom Drift Correction is pulling back. Becomes Lagging
if it takes too long.
_Avoid_: Resyncing, catching up

**Lagging Viewer**:
A Viewer who has stalled, or whose Skew stays beyond tolerance even after Drift Correction. The Room's Sync Policy
decides what happens to them.
_Avoid_: Slow client

**Joining**:
The state of a Viewer who entered a Room mid-playback and is loading before merging in at an agreed moment. A Joining
Viewer is not a Lagging Viewer, and the Room never waits for them, under any Sync Policy.
_Avoid_: Late joiner, buffering

**Away**:
The state of a Viewer whose Beko tab is hidden: still listening, not watching. An Away Viewer gets lower picture
quality to spare their machine (unless they turn this off), and the Room never waits for them.
_Avoid_: Idle, AFK, background

**Break Request**:
A Viewer's advance notice that they need a short break. It never pauses anything by itself: the Room is told, others
can signal they will wait, and whoever holds Playback Control pauses at a moment that suits the scene.
_Avoid_: Raise hand, pause request
