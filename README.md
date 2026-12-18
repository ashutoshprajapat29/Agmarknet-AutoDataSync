# KhetiQ — Agmarknet 2.0 Mandi Bhav Sync Engine

Autonomous, serverless data pipeline that extracts live commodity daily prices and arrivals from the Indian Government's **Agmarknet 2.0 Portal** (`api.agmarknet.gov.in`) and synchronizes them into Supabase for **KhetiQ**.

Runs on **GitHub Actions** (triggered deterministically by a **Cloudflare Workers Cron Dispatcher** to bypass GitHub's congested `on: schedule` queue) with hybrid CAPTCHA solving (instant plaintext audio endpoint with Google **Gemini 3.1 Flash Lite** vision fallback).

---

## Architecture Overview

```
Cloudflare Workers Cron Dispatcher (`cron-dispatcher/`)
  │ Cron: `45 7,9,11,12,14,17 * * *` (UTC)
  │ Sends authenticated `workflow_dispatch` POST (~1 min past trigger)
  ▼
GitHub Actions Runner (`sync.yml` on `ashutoshprajapat29/Agmarknet-AutoDataSync`)
  │ (+ 1 daily `on: schedule` fallback cron: `12 15 * * *` UTC)
  │ 1. Fetches CAPTCHA challenge from Agmarknet 2.0 API Gateway
  │ 2. Solves via audio accessibility endpoint, falling back to Gemini 3.1 Flash Lite
  │ 3. Fetches priority state price & arrival data
  ▼
Supabase Database (`mandi_prices`)
  │ Upserts unique records (deduplicated by state, district, market, commodity, variety, grade, date)
  ▼
KhetiQ Web & Android App
```

---

## Sync Schedule (IST)

The **6 primary daily waves** are triggered by the Cloudflare Worker `khetiq-mandi-cron-dispatcher` using a single UTC cron expression (`45 7,9,11,12,14,17 * * *`). A single GitHub Actions `on: schedule` cron remains enabled as a safety-net fallback.

| Sync Window | Trigger Source | UTC Cron | Scheduled Time (IST) | APMC Phase / Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Wave 1** | Cloudflare Worker | `45 7 * * *` | **01:15 PM IST** | Midday arrivals & early prices |
| **Wave 2** | Cloudflare Worker | `45 9 * * *` | **03:15 PM IST** | Afternoon active auctions |
| **Wave 3** | Cloudflare Worker | `45 11 * * *` | **05:15 PM IST** | 5 PM mandi data upload peak |
| **Wave 4** | Cloudflare Worker | `45 12 * * *` | **06:15 PM IST** | Evening auction closing rates |
| **Wave 5** | Cloudflare Worker | `45 14 * * *` | **08:15 PM IST** | Night returns & consolidation |
| **Wave 6** | Cloudflare Worker | `45 17 * * *` | **11:15 PM IST** | Final EOD freeze before midnight rollover |
| **Safety Net** | GitHub Actions (`sync.yml`) | `12 15 * * *` | **08:42 PM IST** *(often delayed)* | Backup EOD sweep (<6 AM rollover fetches previous day) |

| **Daily Cleanup** | GitHub Actions (`cleanup.yml`) | `30 20 * * *` | **02:00 AM IST** *(may delay a few hours)* | Tiered retention purge (30d priority, 7d others) |

> **Verified (2026-12-18):** All 6/6 Cloudflare Worker cron invocations fired at `:45:59Z`, completed at `:46:01Z` (`outcome: ok`, HTTP `204`, `1.2–2.0s` wall time), and triggered 6/6 successful `workflow_dispatch` GitHub Actions runs on `sync.yml`. The GitHub Actions fallback `schedule` run was delayed ~4.5h (`19:43:05Z` / `01:13 AM IST` Dec 19), confirming the benefit of the Cloudflare dispatcher.

A monthly keepalive workflow (`.github/workflows/keepalive.yml`, `0 0 1 * *`) prevents GitHub from automatically disabling scheduled workflows.

---

## Covered Priority States

By default, the engine covers the top 10 core agricultural states:
1. Madhya Pradesh (id: 19)
2. Uttar Pradesh (id: 34)
3. Rajasthan (id: 29)
4. Punjab (id: 28)
5. Haryana (id: 12)
6. Bihar (id: 5)
7. Gujarat (id: 11)
8. Maharashtra (id: 20)
9. Karnataka (id: 16)
10. Kerala (id: 17)

*(Any state or all 33 Indian states can be targeted on demand via manual trigger).*

---

## Repository Setup & Deployment

### 1. Create a Public GitHub Repository
Create a new public repository on GitHub (e.g., `khetiq-mandi-sync`). Public repositories receive **unlimited free GitHub Actions runner minutes**.

### 2. Configure Repository Secrets
Navigate to **Settings > Secrets and variables > Actions** in your GitHub repository and add the following 3 repository secrets:

| Secret Name | Value Description |
| :--- | :--- |
| `SUPABASE_URL` | Your Supabase project URL (`https://your-project.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Your Supabase `service_role` secret key (for write/upsert access) |
| `GEMINI_API_KEY` | Google AI Studio Gemini API Key |

### 3. Push Code to GitHub
```bash
git init
git add .
git commit -m "feat: initial commit for autonomous mandi sync engine"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/khetiq-mandi-sync.git
git push -u origin main
```

### 4. Deploy the Cloudflare Workers Cron Dispatcher (`cron-dispatcher/`)
The Worker in `cron-dispatcher/` (`khetiq-mandi-cron-dispatcher`) uses the `cf` CLI and typed `cloudflare.config.ts` with Workers Logs & Traces enabled (`headSamplingRate: 1`).

1. **Create a fine-grained GitHub PAT** scoped to `ashutoshprajapat29/Agmarknet-AutoDataSync` with **Actions: Read and write** permission.
2. **Configure local dev secret** (for `cf dev`):
   ```bash
   cd cron-dispatcher
   cp .dev.vars.example .dev.vars
   # Set GITHUB_DISPATCH_TOKEN=<your_pat>
   ```
3. **Install, verify, and deploy:**
   ```bash
   npm install
   npm run build
   npm run dry-run
   npm run deploy
   ```
   *(To update only the `GITHUB_DISPATCH_TOKEN` secret on Cloudflare without changing config, pass `--secrets-file .dev.vars` to `cf deploy`, or run `npx wrangler secret put GITHUB_DISPATCH_TOKEN --name khetiq-mandi-cron-dispatcher`.)*
4. **Live monitoring:** Each scheduled invocation emits structured JSON logs (`event: "workflow_dispatched"` with HTTP `204` on success, or `event: "dispatch_failed"` / `"dispatch_error"` on failure). Inspect via Cloudflare Workers Observability or `npx wrangler tail khetiq-mandi-cron-dispatcher`.

Configured bindings in `cron-dispatcher/cloudflare.config.ts`:
- `GITHUB_OWNER`: `ashutoshprajapat29`
- `GITHUB_REPO`: `Agmarknet-AutoDataSync` (canonical target; `KhetiQ-Mandi_Sync` redirects here)
- `GITHUB_WORKFLOW_ID`: `sync.yml`
- `GITHUB_REF`: `main`
- `GITHUB_DISPATCH_TOKEN`: Cloudflare secret (`secret_text`)

---

## On-Demand Backfills & Manual Triggers

You can trigger a manual sync directly from the GitHub web UI:
1. Go to the **Actions** tab in the repository.
2. Select **Agmarknet Mandi Sync** from the left sidebar.
3. Click **Run workflow**.
4. *(Optional)* Provide inputs:
   - **Start Date:** `YYYY-MM-DD` (e.g. `2026-10-10`)
   - **End Date:** `YYYY-MM-DD` (e.g. `2026-10-11`)
   - **Specific States:** e.g. `madhya pradesh,rajasthan` or `all`
5. Click the green **Run workflow** button.

---

## Daily Retention Cleanup (`cleanup.yml` / `src/cleanup.js`)

Replaces the Firebase Cloud Scheduler `cleanupOldMandiRecords` job using the same existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` repository secrets:

- **Priority states (10 states from `CORE_NORTHERN_STATES`):** retain last **30 days**.
- **All other states** (built-in list + legacy aliases + `get_states` RPC): retain last **7 days**.
- Computes cutoffs in **IST** and deletes date-by-date per state to prevent PostgREST timeouts.
- Scheduled daily at `30 20 * * *` UTC (**02:00 AM IST**).
- Manual runs in **Actions → Daily Mandi Cleanup → Run workflow** default to `dry_run: true` so you can preview eligible row counts before deleting.

---

## Local Development & Testing

```bash
# 1. Install dependencies
npm install

# 2. Configure local environment
cp .env.example .env
# Edit .env with your keys

# 3. Test CAPTCHA solving
npm run test:captcha

# 4. Run local sync for today
npm start

# 5. Preview / run retention cleanup
npm run cleanup:dry-run
npm run cleanup
```
