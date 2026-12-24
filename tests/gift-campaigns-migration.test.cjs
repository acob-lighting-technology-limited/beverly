"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const migrationPath = path.join(root, "supabase/migrations/20261222120000_gift_campaigns.sql");
const rollbackPath = path.join(root, "supabase/rollbacks/20261222120000_gift_campaigns.rollback.sql");
assert(fs.existsSync(migrationPath), "missing gift campaigns migration");
assert(fs.existsSync(rollbackPath), "missing gift campaigns rollback");
const sql = fs.readFileSync(migrationPath, "utf8").toLowerCase().replace(/\s+/g, " ");
const rollback = fs.readFileSync(rollbackPath, "utf8").toLowerCase();

const tables = ["gift_campaigns", "gift_campaign_recipients", "gift_campaign_events", "gift_campaign_tokens"];
for (const table of tables) {
  assert(sql.includes(`create table if not exists public.${table}`), `missing ${table}`);
  assert(sql.includes("format('alter table public.%i force row level security'") || sql.includes(`alter table public.${table} force row level security`), `missing forced rls: ${table}`);
  assert(rollback.includes(`drop table if exists public.${table}`), `rollback must drop ${table}`);
}

// Rules the database must enforce on its own.
assert(sql.includes("unique (campaign_id, meter_id)") || sql.includes("constraint gift_recipients_one_per_campaign unique (campaign_id, meter_id)"), "one gift per meter per campaign");
assert(sql.includes("approved_by <> created_by"), "maker must never be the checker");
assert(sql.includes("approved_dry_run_hash is distinct from new.dry_run_hash"), "approval must bind to the reviewed list");
assert(sql.includes("gift campaign list is frozen after approval"), "the approved list must be frozen");
assert(sql.includes("gift campaign events are append-only"), "events must be immutable");
assert(sql.includes("for update of r skip locked"), "claims must be safe across workers");
assert(sql.includes("provider_receipt_ref is not null and delivered_at is not null"), "delivered needs a provider receipt");
assert(sql.includes("pilot_size integer not null default 3"), "pilot defaults to three meters");
assert(!/kwh_per_meter numeric\([^)]*\) not null default/.test(sql), "kWh per meter has no default: staff choose it per campaign");

// Staff may read by permission; only the service role writes. Tokens are never readable by staff.
assert(sql.includes("private.has_permission(%l)"), "staff reads must be permission gated");
assert(sql.includes("gift.campaigns.view"), "missing view permission");
assert(!/grant\s+(insert|update|delete)[^;]*to\s+authenticated/.test(sql), "staff must not get write grants");
assert(sql.includes("revoke all on public.gift_campaign_tokens from anon, authenticated"), "tokens must be hidden from staff");
assert(!/create policy[^;]*gift_campaign_tokens/.test(sql), "tokens table must have no policy");
assert(sql.includes("revoke all on function public.claim_gift_recipients(uuid, integer, boolean) from public, anon, authenticated"), "claim function must be service-role only");

// Pushed migrations must stay in step with the backend.
const rbac = fs.readFileSync(path.join(root, "backend/wallet/src/services/rbac.ts"), "utf8");
for (const key of ["gift.campaigns.view", "gift.campaigns.create", "gift.campaigns.approve", "gift.campaigns.dispatch", "gift.reports.export"]) {
  assert(rbac.includes(`'${key}'`), `rbac catalog is missing ${key}`);
}
const state = fs.readFileSync(path.join(root, "backend/wallet/src/services/gift-state.ts"), "utf8");
const statuses = [...sql.match(/status text not null default 'draft' check \(status in \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
for (const status of statuses) assert(state.includes(`'${status}'`), `gift-state.ts does not know campaign status ${status}`);
// A meter is never credited twice: only queued or failed rows can be claimed, so a delivered row is never picked up again.
assert(/claim_gift_recipients[\s\S]*r\.status in \('queued', 'failed'\)[\s\S]*for update of r skip locked/.test(sql), "claim takes only queued or failed rows, with row locks");
assert(/delivered requires|provider_receipt_ref/.test(sql), "delivered needs a receipt");

console.log(JSON.stringify({ status: "gift campaigns migration contract passed", tables: tables.length, campaignStatuses: statuses.length }));
