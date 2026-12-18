/**
 * cleanup.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Daily tiered retention cleanup for Supabase `mandi_prices`:
 *   - Priority states (CORE_NORTHERN_STATES, 10 states): retain last 30 days
 *   - All other states (incl. legacy name aliases):      retain last 7 days
 *
 * Uses IST-based cutoff dates and deletes date-by-date per state to avoid
 * PostgREST statement timeouts on large backlogs.
 *
 * CLI Usage:
 *   node src/cleanup.js [--dry-run] [--priority-days=30] [--other-days=7]
 *
 * Env Vars:
 *   SUPABASE_URL               (required)
 *   SUPABASE_SERVICE_ROLE_KEY  (required)
 *   DRY_RUN                    (optional: "true" / "1")
 *   PRIORITY_RETENTION_DAYS    (optional: default 30)
 *   OTHER_RETENTION_DAYS       (optional: default 7)
 * ─────────────────────────────────────────────────────────────────────────────
 */

const { createClient } = require("@supabase/supabase-js");
const { CORE_NORTHERN_STATES, ALL_AGMARKNET_STATES } = require("./config");

// Extra state/UT names and legacy aliases tracked by KhetiQ-App/functions/src/constants.ts
const EXTRA_KNOWN_STATES = [
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli",
  "Daman and Diu",
  "NCT of Delhi",
  "Keralam",
  "Lakshadweep",
  "Pondicherry",
];

const BATCH_DATE_LIMIT = 200;
const MAX_PASSES_PER_STATE = 20;
const SLEEP_BETWEEN_DELETES_MS = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePositiveInt(raw, label, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid ${label}: "${raw}". Expected a positive integer.`);
  }
  return n;
}

function parseArgs(argv) {
  let dryRun = /^(true|1|yes)$/i.test((process.env.DRY_RUN || "").trim());
  let rawPriorityDays = process.env.PRIORITY_RETENTION_DAYS;
  let rawOtherDays = process.env.OTHER_RETENTION_DAYS;

  for (const arg of argv) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--priority-days=")) {
      rawPriorityDays = arg.split("=")[1];
    } else if (arg.startsWith("--other-days=")) {
      rawOtherDays = arg.split("=")[1];
    }
  }

  return {
    dryRun,
    priorityDays: parsePositiveInt(rawPriorityDays, "priority retention days", 30),
    otherDays: parsePositiveInt(rawOtherDays, "other retention days", 7),
  };
}

function getIstDateString(offsetDays = 0, now = new Date()) {
  const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  istNow.setUTCDate(istNow.getUTCDate() - offsetDays);
  return istNow.toISOString().split("T")[0];
}

async function resolveNonPriorityStates(supabase, priorityStates) {
  const prioritySet = new Set(priorityStates);
  const allKnown = new Set([
    ...ALL_AGMARKNET_STATES.map((s) => s.name),
    ...EXTRA_KNOWN_STATES,
  ]);

  try {
    const { data, error } = await supabase.rpc("get_states");
    if (error) {
      console.warn(`⚠️  get_states RPC unavailable (${error.message}); using built-in state list.`);
    } else if (Array.isArray(data)) {
      for (const row of data) {
        const name = typeof row === "string" ? row : row?.state;
        if (name && typeof name === "string" && name.trim()) {
          allKnown.add(name.trim());
        }
      }
    }
  } catch (err) {
    console.warn(`⚠️  get_states RPC failed (${err.message}); using built-in state list.`);
  }

  return [...allKnown].filter((s) => !prioritySet.has(s)).sort();
}

async function cleanupState(supabase, state, cutoffStr, dryRun) {
  const { count: oldCount, error: countErr } = await supabase
    .from("mandi_prices")
    .select("*", { count: "exact", head: true })
    .eq("state", state)
    .lt("arrival_date", cutoffStr);

  if (countErr) {
    console.error(`  ❌ [${state}] Count failed (< ${cutoffStr}): ${countErr.message}`);
    return { deleted: 0, error: true };
  }

  if (!oldCount || oldCount === 0) {
    return { deleted: 0, error: false };
  }

  if (dryRun) {
    console.log(`  [DRY RUN] [${state}] Would delete ${oldCount} rows (< ${cutoffStr}).`);
    return { deleted: oldCount, error: false };
  }

  console.log(`  [${state}] Deleting ${oldCount} rows (< ${cutoffStr})...`);
  let deletedForState = 0;
  let hadError = false;

  for (let pass = 1; pass <= MAX_PASSES_PER_STATE; pass++) {
    const { data: dateRows, error: dateErr } = await supabase
      .from("mandi_prices")
      .select("arrival_date")
      .eq("state", state)
      .lt("arrival_date", cutoffStr)
      .order("arrival_date", { ascending: true })
      .limit(BATCH_DATE_LIMIT);

    if (dateErr) {
      console.error(`    ❌ [${state}] Failed fetching old dates: ${dateErr.message}`);
      hadError = true;
      break;
    }

    const uniqueDates = [...new Set((dateRows || []).map((r) => r.arrival_date).filter(Boolean))];
    if (uniqueDates.length === 0) {
      break;
    }

    let passHadError = false;
    for (const arrivalDate of uniqueDates) {
      const { error: delErr, count } = await supabase
        .from("mandi_prices")
        .delete({ count: "exact" })
        .eq("state", state)
        .eq("arrival_date", arrivalDate);

      if (delErr) {
        console.error(`    ❌ [${state}] Error deleting ${arrivalDate}: ${delErr.message}`);
        hadError = true;
        passHadError = true;
      } else {
        deletedForState += count || 0;
      }
      await sleep(SLEEP_BETWEEN_DELETES_MS);
    }

    // Avoid infinite retry loops on a failing date
    if (passHadError) {
      break;
    }
  }

  if (!hadError) {
    // Check if any rows remain after batched date passes
    const { count: remaining, error: remCheckErr } = await supabase
      .from("mandi_prices")
      .select("*", { count: "exact", head: true })
      .eq("state", state)
      .lt("arrival_date", cutoffStr);

    if (remCheckErr) {
      console.error(`  ❌ [${state}] Remaining count check failed: ${remCheckErr.message}`);
      hadError = true;
    } else if (remaining && remaining > 0) {
      console.warn(`  ⚠️  [${state}] ${remaining} rows still remain older than ${cutoffStr} (increase MAX_PASSES_PER_STATE or re-run).`);
    }
  }

  console.log(`  [${state}] Purged ${deletedForState} rows.`);
  return { deleted: deletedForState, error: hadError };
}

async function main() {
  const { dryRun, priorityDays, otherDays } = parseArgs(process.argv.slice(2));
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    console.error("❌ Fatal: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured as environment variables.");
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
  });

  const priorityStates = CORE_NORTHERN_STATES.map((s) => s.name);
  const istToday = getIstDateString(0);
  const cutoffPriority = getIstDateString(priorityDays);
  const cutoffOther = getIstDateString(otherDays);

  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  KHETIQ — DAILY MANDI PRICES RETENTION CLEANUP");
  console.log("═══════════════════════════════════════════════════════════════");
  console.log(`Mode:                    ${dryRun ? "DRY RUN (no rows will be deleted)" : "LIVE DELETE"}`);
  console.log(`Reference Date (IST):    ${istToday}`);
  console.log(`Priority States (${priorityDays}d):  < ${cutoffPriority} (${priorityStates.length} states)`);
  console.log(`Other States (${otherDays}d):      < ${cutoffOther}\n`);

  const { count: initialTotal, error: initErr } = await supabase
    .from("mandi_prices")
    .select("*", { count: "exact", head: true });

  if (initErr) {
    console.warn(`⚠️  Could not read initial total row count: ${initErr.message}`);
  } else {
    console.log(`Initial total rows in mandi_prices: ${initialTotal}\n`);
  }

  let totalProcessed = 0;
  let errorCount = 0;

  console.log(`--- Phase 1: Priority States (retain ${priorityDays} days) ---`);
  for (const state of priorityStates) {
    const res = await cleanupState(supabase, state, cutoffPriority, dryRun);
    totalProcessed += res.deleted;
    if (res.error) errorCount++;
  }

  const nonPriorityStates = await resolveNonPriorityStates(supabase, priorityStates);
  console.log(`\n--- Phase 2: Non-Priority States (retain ${otherDays} days, ${nonPriorityStates.length} states) ---`);
  for (const state of nonPriorityStates) {
    const res = await cleanupState(supabase, state, cutoffOther, dryRun);
    totalProcessed += res.deleted;
    if (res.error) errorCount++;
  }

  console.log("\n--- Summary ---");
  if (dryRun) {
    console.log(`DRY RUN complete. Rows eligible for deletion: ${totalProcessed}`);
  } else {
    const { count: finalTotal, error: finalErr } = await supabase
      .from("mandi_prices")
      .select("*", { count: "exact", head: true });

    console.log(`Total rows purged: ${totalProcessed}`);
    if (!finalErr && typeof finalTotal === "number") {
      console.log(`Final total rows remaining: ${finalTotal}`);
    }
  }

  if (errorCount > 0) {
    console.error(`❌ Completed with ${errorCount} state error(s).`);
    process.exit(1);
  }

  console.log("✅ Mandi cleanup completed successfully.");
}

main().catch((err) => {
  console.error("❌ Fatal cleanup error:", err.message || err);
  process.exit(1);
});
