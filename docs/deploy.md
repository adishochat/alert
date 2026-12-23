# Deployment contract

What this repository offers to whatever deploys it.

| | |
|---|---|
| Needs | Node 22.18 or later |
| Skip the deploy when only these change | `docs/`, `replay/`, `*.md` |
| Install | `npm ci` |
| Test | `npx vitest run`: no network, no keys, under a minute |
| Build | none; `npm run typecheck` may run after the tests |
| Start | `npm start`, from the installed folder; listens on `HOST:PORT`, by default `127.0.0.1:4400`, which only the local machine reaches |
| Deploy check | `GET /ready` → 200 within 10 seconds |
| Dashboard check | `GET /health` → 200 healthy, 503 not |
| Must survive a deploy | `.env`, `data/` and `replay/data/` |
| Must not be readable by other users | `.env` and `data/` |
| Rollback | on a failed check, install the previous commit. It works on the newer database, because migrations only add |
| Stop | `SIGTERM`, done within 5 seconds |
| After any exit | must be started again, whatever the exit code: it ends itself after an unexpected error |

The settings are described in the [README](../README.md#settings). The paths `data/` and `replay/data/` are relative to the
installed folder; if `ALERT_DB` points elsewhere, the same two rules hold for its folder.
