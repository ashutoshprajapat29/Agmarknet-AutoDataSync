# KhetiQ — Agmarknet 2.0 Mandi Bhav Sync Engine

Autonomous, serverless data pipeline that extracts live commodity daily prices and arrivals from the Indian Government's **Agmarknet 2.0 Portal** (`api.agmarknet.gov.in`) and synchronizes them into Supabase for **KhetiQ**.

Runs 100% free on **GitHub Actions** with AI-assisted CAPTCHA solving powered by Google's **Gemini 3.1 Flash Lite**.

---

## Architecture Overview

```
Agmarknet 2.0 API Gateway
  │ (Protected by alphanumeric CAPTCHA)
  ▼
GitHub Actions Cron Runner
  │ 1. Fetches CAPTCHA challenge
  │ 2. Solves via Gemini 3.1 Flash Lite (~2.1s)
  │ 3. Fetches priority state price & arrival data
  ▼
Supabase Database (`mandi_prices`)
  │ Upserts unique records (deduplicated by state, district, market, commodity, variety, grade, date)
  ▼
KhetiQ Web & Android App
```

---

## Sync Schedule (IST)

The workflow runs **6 times daily** (with UTC cron triggers offset by ~7.7–9.3h to compensate for GitHub Actions cron queue latency so runs land during peak APMC upload windows in IST):

| Sync Window | UTC Cron | Cron Time (IST) | Expected Execution (IST) | APMC Phase / Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Wave 1** | `18 1 * * *` | `06:48 AM IST` | **~02:00 – 03:00 PM IST** | Midday arrivals & early prices |
| **Wave 2** | `18 2 * * *` | `07:48 AM IST` | **~04:00 – 05:00 PM IST** | Afternoon active auctions |
| **Wave 3** | `22 3 * * *` | `08:52 AM IST` | **~05:00 – 06:00 PM IST** | 5 PM mandi data upload peak |
| **Wave 4** | `4 4 * * *` | `09:34 AM IST` | **~06:00 – 07:00 PM IST** | Evening auction closing rates |
| **Wave 5** | `42 5 * * *` | `11:12 AM IST` | **~08:00 – 09:00 PM IST** | Night returns & consolidation |
| **Wave 6** | `12 15 * * *` | `08:42 PM IST` | **~04:00 – 04:45 AM IST (+1d)** | Final EOD reconciliation & freeze (after 8:30 PM if on time; <6 AM rollover fetches previous day) |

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
```
