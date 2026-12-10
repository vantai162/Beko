# Beko

A self-hosted, low-latency watch party: everyone in the room sees the same frame at the same time.

| Folder | Content |
|---|---|
| `server/` | ASP.NET Core: LiveKit tokens, SignalR sync hub, serves the web build |
| `web/` | React + Vite + TS: publisher, viewer, latency dashboard |
| `tools/` | Test video generation, measurement scripts |
| `deploy/` | LiveKit config and packaging |
| `docs/` | Design notes, measurement results |

Working rules: [AGENTS.md](AGENTS.md).
