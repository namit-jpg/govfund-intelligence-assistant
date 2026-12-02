# Running on Convex

The portal now runs entirely on Convex. There is no VM, nginx, SQLite file or systemd timer to manage.

| Piece | Before (VM) | Now (Convex) |
|---|---|---|
| REST API | FastAPI routers in `backend/routers/` | HTTP actions in `convex/http.ts`, same paths and JSON shapes |
| Database | SQLite via SQLAlchemy (`backend/models.py`) | Convex tables in `convex/schema.ts` |
| Ingestion, trackers, AI | `backend/services/*.py` | `convex/lib/*.ts`, long jobs in `convex/jobs.ts` |
| Excel / TEC file handling | pandas + xlsxwriter | SheetJS in a Node action (`convex/files.ts`) |
| Daily tracker refresh | `deploy/govfund-tracker.timer` | Convex cron (`convex/crons.ts`), hourly check of each tracker's `next_run_at` |
| Web portal | `web/` served by FastAPI at `/app/` | `web/` built to `dist/` and served by `@convex-dev/static-hosting` at `/` (`/app/...` redirects) |
| AI briefing | OpenAI chat + web search | Claude Haiku 5.5 with Anthropic web search (`convex/lib/ai.ts`) |

The Python backend and Streamlit files are still in the repo for reference but are no longer used by the Convex deployment.

## Deployments

- Convex project: `govfund-intelligence-assistant` (team `namit-dasappanavar`)
- Dev deployment: `exciting-dinosaur-629`, portal at https://exciting-dinosaur-629.convex.site

## Environment variables

Set these on the Convex deployment (add `--prod` for production):

```bash
npx convex env set FEC_API_KEY 'your OpenFEC key'
npx convex env set ANTHROPIC_API_KEY 'sk-ant-...'
```

Optional: `ANTHROPIC_MODEL` (default `claude-haiku-5-5`). The AI briefing uses Anthropic's server-side web search for public context.

## Develop

```bash
npm install
npx convex dev            # pushes convex/ on every save
npm run upload:dev        # builds web/ into dist/ (hashed asset names) and uploads it to dev
npm run typecheck
```

## Deploy to production

```bash
npm run deploy            # pushes convex/ to prod and uploads web/
```

## Differences from the FastAPI version

- Ids are still sequential numbers, kept in a `counters` table.
- FEC snapshots (`/ingestion/fec-runs/{id}/json`) no longer embed each record's raw OpenFEC payload; the raw payload is still kept in `raw_records`.
- Analytics are computed by paging through the transactions table on each request, which is fine for tens of thousands of rows. Beyond that, move the aggregates into stored summary tables.
