import { bindings, defineConfig, triggers } from "@cloudflare/config/public";

export default defineConfig({
  worker: {
    name: "khetiq-mandi-cron-dispatcher",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-12-15",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 1,
      },
    },
    triggers: [
      // 6 daily IST sync waves expressed in UTC (IST = UTC+05:30):
      // 07:45 UTC -> 13:15 IST (Midday arrivals)
      // 09:45 UTC -> 15:15 IST (Afternoon active auctions)
      // 11:45 UTC -> 17:15 IST (5 PM mandi upload peak)
      // 12:45 UTC -> 18:15 IST (Evening closing rates)
      // 14:45 UTC -> 20:15 IST (Night returns consolidation)
      // 17:45 UTC -> 23:15 IST (Final EOD freeze before midnight rollover)
      triggers.scheduled({ schedule: "45 7,9,11,12,14,17 * * *" }),
    ],
    env: {
      GITHUB_OWNER: bindings.text("ashutoshprajapat29"),
      GITHUB_REPO: bindings.text("Agmarknet-AutoDataSync"),
      GITHUB_WORKFLOW_ID: bindings.text("sync.yml"),
      GITHUB_REF: bindings.text("main"),
      GITHUB_DISPATCH_TOKEN: bindings.secret(),
    },
  },
});
