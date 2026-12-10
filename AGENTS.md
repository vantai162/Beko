# AGENTS.md

Rules for agents (Claude, Codex, Copilot...) and humans working in this repo. Read all of it before changing code.

## Project

Beko is a self-hosted, low-latency watch party: one publisher, many viewers, everyone sees the same frame at the same
time. The current scope is a minimal build done in 2 weeks:

- The SFU is **LiveKit** (we do not write our own SFU).
- One **ASP.NET Core** app issues LiveKit tokens, hosts the SignalR hub for sync, and serves the web build.
- A **React + Vite + TypeScript** web app for the publisher, the viewers and the latency dashboard.

Out of scope, do not add unless asked: a custom SFU (Go + Pion), WHIP/WHEP, coturn, Caddy/nginx, Redis, a database,
chart libraries.

## Layout

```
server/   ASP.NET Core: POST /api/token, SignalR hub (/hubs/room), serves the web build from wwwroot
web/      React + Vite + TS: publisher, viewer, dashboard; livekit-client, @microsoft/signalr, jsQR
tools/    test video generation (ffmpeg, QR/clock burned into every frame), measurement scripts
deploy/   LiveKit config (livekit.yaml) and packaging files
docs/     design notes, measurement results
.github/  CI: web-ci.yml runs on every PR into main and every push to main
docker-compose.yml   (at the root) runs livekit + server with one command
```

Publisher and viewers share one web app. The role comes from the token the backend issues; do not split it into two
apps.

## Git

- **Never commit, push or open a PR unless the user has allowed it.** Each permission covers that one time only.
- Never commit on `main`. Branch as `feat/<slug>`, `fix/<slug>` or `chore/<slug>`.
- Commit message:

  ```
  <what>(<where>): <short description>

  - detail if needed
  ```

  - `<what>` is one of `feat`, `fix`, `chore`.
  - `<where>` is the area touched: `server`, `web`, `tools`, `deploy`, `docs`, `root`.
  - Lowercase, imperative, no trailing period. Example: `feat(web): add viewer page`.
  - The body says *why* when the diff alone does not.
- A PR description stands on its own: summarize the scope inline, state what is out of scope, never cite a gitignored
  file.

## Secrets and config

- Never put a secret (LiveKit API key/secret, tokens) in code, a commit message or a diff.
- Real files (`.env`, `appsettings.Development.json` with secrets) are gitignored; commit the matching `.example`.
  Real values come from environment variables.

## Code

- **Don't over-comment.** Comment only when needed: one short line that explains *why*, not *what*.
- Keep it small and simple. No new abstraction, library or service without a real need.
- Naming: TypeScript `camelCase`, C# standard .NET conventions (`PascalCase` for types and members). JSON over SignalR
  and REST is `camelCase` (the ASP.NET Core default); never rename on one side only.
- The SignalR message contract (method names, payload shapes) is declared in one place per side
  (`server/.../Hubs`, `web/src/modules/room/room.types.ts`); change both sides in the same change.
- Media connectivity sits behind one interface (`MediaTransport`) so swapping LiveKit for another SFU does not touch
  the UI.

## Frontend (web/)

### Layout

```
web/src/
├── modules/<feature>/     room, publisher, viewer, dashboard
│   ├── components/        one component per file
│   ├── <feature>.hooks.ts all custom hooks of the feature
│   └── <feature>.types.ts types and contracts of the feature
├── lib/                   pure TS logic, no React: clock sync, sync thresholds, QR decoding, MediaTransport
├── shared/                reusable UI components and hooks used by several features
└── app/                   entry point, routes, providers
```

### Components

- **One component per file.** The file name is the component name in `PascalCase` (`ViewerPlayer.tsx`).
- Named exports only, no `export default`.
- Props are typed with a `type <Name>Props`. No `any`.
- A component renders and wires events. Logic that is more than a few lines goes into a hook or `lib/`.

### Hooks

- **All custom hooks of a feature live in one file**, `<feature>.hooks.ts`. Never declare a custom hook inside a
  component file. Split the file only when it grows hard to read, and then into `hooks/` inside the feature.
- Hooks connect React to `lib/`; the rules themselves (offset math, threshold decisions) stay in `lib/` as plain
  functions so they can be unit tested without React.
- Keep `react/rules-of-hooks` and `react/exhaustive-deps` on as errors (`.oxlintrc.json`). Never silence them with a
  comment to hide a missing dependency.


### State and performance

- Start with local `useState`. Room-wide state (connection, role, participants, current preset) lives in one context
  per feature; no extra state library.
- Values that change every frame or every few milliseconds (measured delay, jitter buffer target, frame timestamps)
  go in `useRef`, not state. Push them to the UI at a throttled rate (a few times per second).

### UI library and design tokens

- UI is Ant Design 6. Build layout with its components (`Layout`, `Flex`, `Space`, `Card`, `Typography`...) before
  writing custom CSS. No Tailwind, no CSS-in-JS library other than what antd ships.
- Every color, font and radius comes from `src/shared/theme/tokens.ts`:
  - `antdTheme` is passed to `ConfigProvider` once in `AppProviders`; antd components pick it up automatically.
  - Inside a component, read theme values with `theme.useToken()` (`token.colorPrimary`, `token.colorTextSecondary`).
  - Values antd has no token for (`syncColors`, `tabularNums`) are exported from `tokens.ts` and imported directly.
- Never write a raw hex or `rgb()` in a component; add it to `tokens.ts` instead.
- `style` holds layout values (width, margin, gap) and runtime values (a bar width from a measured delay), never colors.
- Use `tabularNums` on numbers that update live (delays, offsets) so they do not jitter.
- Use `App.useApp()` for `message`, `notification` and `modal`, not the static `message.success(...)` functions,
  so they follow the theme.

### Format and lint

- Prettier `printWidth` 120, 2 spaces, double quotes, semicolons.
- Lint with oxlint (`.oxlintrc.json`): no `any`, `type` over `interface`, no default exports, no `console.log`.
- Import from `src` with the `~/` alias (`~/shared/theme/tokens`).

## Time and sync

This is the core of the project; getting it wrong breaks the whole point.

- Every timestamp sent over the network is **UTC epoch milliseconds** (a number), never a local time string.
- The clock is an input: sync and measurement logic takes a `now()` function (already corrected by the server
  offset) instead of calling `Date.now()` / `performance.now()` / `DateTime.UtcNow` directly, so tests can pin time.
- Sync thresholds (dead zone, adjustment step, jump threshold, target delay) are named constants in one place, never
  magic numbers scattered through the code.

## Testing

- Pure logic (clock offset estimation, target delay selection, threshold-based adjustment) must have unit tests.
- Each behaviour has exactly one test owner; do not write tests that only check "A calls B".
- A bug fix comes with the test that failed before it.

## Scripts

- Bash, idempotent, non-destructive by default. Take arguments instead of hard-coding paths.

## Commands

Update this section as each part is scaffolded.

```bash
docker compose up                 # livekit + server
cd server && dotnet run           # server dev
cd web && npm install            # Node 22+
cd web && npm run dev             # Vite on :5173, proxies /api and /hubs to the server (BEKO_SERVER_URL, default :5080)
cd web && npm run ci              # format:check + lint + type-check + test; run before asking to commit
cd web && npm run build           # production build in web/dist
```

CI (`.github/workflows/web-ci.yml`) runs the same checks as `npm run ci`, then `npm run build`. A check added to
one goes into the other in the same change.

## Keep the rules alive

When code and a rule disagree, fix one of them in the same change. A rule nobody follows is worse than none.
Update this file when the folder layout or the commands change.
