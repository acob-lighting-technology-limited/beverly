"use strict";

const assert = require("node:assert");
const fs = require("node:fs");

const flat = (file) => fs.readFileSync(file, "utf8").toLowerCase().replace(/\s+/g, " ");
const sql = flat("supabase/migrations/20261224120000_gift_dispatch_cron.sql");
const heartbeat = flat("supabase/migrations/20261224200000_gift_dispatch_heartbeat.sql");
const heartbeatRollback = flat("supabase/rollbacks/20261224200000_gift_dispatch_heartbeat.rollback.sql");
const rollback = flat("supabase/rollbacks/20261224120000_gift_dispatch_cron.rollback.sql");
const api = fs.readFileSync("api/reference.js", "utf8");
const dispatch = fs.readFileSync("backend/wallet/src/services/gift-dispatch.ts", "utf8");

// Production has no worker: the gift dispatcher must be reachable through the authenticated cron endpoint.
assert.match(api, /"gift-dispatch"\r?\n\]\);/, "gift-dispatch is an allowed maintenance task");
assert.match(api, /case "gift-dispatch":[\s\S]*runGiftDispatchCron\(\)/, "task runs the cron entry point");

// It is scheduled every minute, with the same Vault secrets as the other wallet jobs, and no secret in the file.
assert(sql.includes("cron.schedule('wallet-gift-dispatch', '* * * * *'"), "scheduled every minute");
assert(sql.includes("vault.decrypted_secrets") && sql.includes("beverly_cron_secret"), "uses Vault secrets");
assert(!/bearer\s+[a-z0-9_-]{16,}/.test(sql), "no secret in the migration");
assert(sql.includes("'?task=gift-dispatch'"), "calls the gift task");

// The shared allow-list function is not redefined here (remote may have changed it).
assert(!sql.includes("function public.invoke_wallet_maintenance"), "does not touch invoke_wallet_maintenance");

// The lease table and functions are locked to the service role.
assert(sql.includes("alter table public.gift_dispatch_lease force row level security"), "lease table forced RLS");
assert(sql.includes("revoke all on public.gift_dispatch_lease from anon, authenticated"), "lease table closed to staff");
for (const [file, fns] of [
  [sql, ["try_acquire_gift_dispatch_lease(integer)", "release_gift_dispatch_lease(uuid)"]],
  [heartbeat, ["try_acquire_gift_dispatch_lease(integer)", "release_gift_dispatch_lease(uuid, text)"]],
]) {
  for (const fn of fns) {
    assert(file.includes(`revoke all on function public.${fn} from public, anon, authenticated`), `${fn} revoked`);
    assert(file.includes(`grant execute on function public.${fn} to service_role`), `${fn} granted to service role only`);
  }
  assert(file.includes("security definer") && file.includes("set search_path = ''"), "definer functions pin search_path");
}
assert(heartbeat.includes("drop function if exists public.release_gift_dispatch_lease(uuid);"), "the old signature is replaced, not overloaded");
assert(heartbeatRollback.includes("drop function if exists public.release_gift_dispatch_lease(uuid, text)"), "heartbeat rollback restores the old signature");

// The lease row doubles as a heartbeat the live board reads, so a dead scheduler is visible.
assert(heartbeat.includes("last_run_at") && heartbeat.includes("last_error"), "lease row records last run and last error");
assert(/set leased_until = now\(\) \+ make_interval\(secs => p_seconds\), holder = gen_random_uuid\(\), last_run_at = now\(\)/.test(heartbeat), "acquire stamps the heartbeat");
assert(dispatch.includes("p_error: failure"), "dispatcher records its failure");
const board = fs.readFileSync("backend/wallet/src/services/gift-campaigns.ts", "utf8");
assert(board.includes("dispatcher: await dispatcherHealth()") && board.includes("from('gift_dispatch_lease')"), "board reports dispatcher health");

// The rollback removes everything, including the schedule.
for (const part of ["cron.unschedule('wallet-gift-dispatch')", "drop function if exists public.invoke_gift_dispatch()", "drop table if exists public.gift_dispatch_lease"]) {
  assert(rollback.includes(part), `rollback: ${part}`);
}

// The dispatcher stops starting sends before the serverless limit and always releases its lease.
assert(/GIFT_CRON_BUDGET_MS = 150_000/.test(dispatch), "time budget is well under the 300s function limit");
assert(/finally \{[\s\S]*release_gift_dispatch_lease/.test(dispatch), "lease released in finally");
const vercel = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
assert(vercel.functions["api/reference.js"].maxDuration >= 300, "cron endpoint keeps its 300s limit");

console.log(JSON.stringify({ status: "gift dispatch cron contract passed" }));
