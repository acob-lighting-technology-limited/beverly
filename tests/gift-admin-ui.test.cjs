const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const router = read("apps/admin/src/router/index.ts");
const shell = read("apps/admin/src/components/AppShell.vue");
const store = read("apps/admin/src/stores/gifts.ts");
const rbac = read("backend/wallet/src/services/rbac.ts");
const views = {
  list: read("apps/admin/src/views/GiftCampaigns.vue"),
  create: read("apps/admin/src/views/GiftCampaignNew.vue"),
  detail: read("apps/admin/src/views/GiftCampaignDetail.vue"),
};

// Every permission the UI asks for exists in the server catalog.
for (const permission of new Set([...(router + shell).matchAll(/'(gift\.[a-z_.]+)'/g)].map((m) => m[1]))) {
  assert(rbac.includes(`'${permission}'`) || rbac.includes(`"${permission}"`), `permission ${permission} is not in the server catalog`);
}

// Routes are guarded by a permission and reachable from the menu.
for (const route of ["/gifts'", "/gifts/new'", "/gifts/:id'"]) {
  const line = router.split("\n").find((l) => l.includes(`path: '${route}`));
  assert(line && /permission: 'gift\.campaigns\./.test(line), `route ${route} needs a gift permission`);
}
assert(/to: '\/gifts'[^\n]*gift\.campaigns\.view/.test(shell), "menu entry is permission gated");

// Stable selectors on the controls that matter (AGENTS.md table and accessibility standard).
const required = {
  list: ["gift-table", "gift-new", "gift-refresh"],
  create: ["gift-form", "gift-name", "gift-kwh", "gift-cap", "gift-notify", "gift-scope", "gift-audience", "gift-save"],
  detail: ["gift-board", "gift-recipients", "gift-dryrun", "gift-report-pdf", "gift-report-xlsx", "gift-search", "gift-status-filter", "gift-station-filter"],
};
for (const [view, ids] of Object.entries(required)) {
  for (const id of ids) assert(views[view].includes(`data-testid="${id}"`), `${view} view is missing data-testid ${id}`);
}
assert(views.detail.includes("`gift-action-${a.key}`"), "action buttons carry a test id per action");

// No tiny text, and no hard-coded defaults for the amount (the user picks kWh per campaign).
for (const [name, source] of Object.entries(views)) {
  for (const m of source.matchAll(/font-size:\s*(\d+)px/g)) assert(Number(m[1]) >= 12, `${name}: text under 12px`);
}
assert(/kwhPerMeter: null/.test(views.create) && /maxTotalKwh: null/.test(views.create), "kWh and cap start empty");

// Safety behaviour in the UI.
assert(views.detail.includes("reviewedHash") && views.detail.includes("dry_run_hash"), "approve sends the reviewed hash");
assert(/isMaker/.test(views.detail) && /A different person must approve/.test(views.detail), "maker cannot approve their own campaign");
assert(/needsReason/.test(views.detail) && /'kill'/.test(views.detail), "stopping needs a reason");
assert(/pilot\/release/.test(views.detail) && /pilot_review/.test(views.detail), "full run is released only from pilot review");
assert(/!report\.reconciliation\.balanced/.test(views.detail), "an unbalanced report is flagged");
assert(views.detail.includes("pilot/exclude") && /gift-exclude-/.test(views.detail), "a stuck pilot meter can be excluded from the board");
assert(views.detail.includes('data-testid="gift-dispatcher-warning"') && /dispatcherMessage/.test(views.detail), "a stalled or missing scheduler is shown on the board");

// The poller never overlaps, backs off, pauses when hidden and stops when nothing can change.
assert(/generation/.test(store) && /document\.hidden/.test(store) && /MAX_DELAY_MS/.test(store) && /isFinal/.test(store), "board polling guards");
assert(/stopBoardPolling\(\)/.test(views.detail) || /gifts\.reset\(\)/.test(views.detail), "polling stops when the page closes");

console.log(JSON.stringify({ status: "gift admin ui contract passed", views: Object.keys(views).length }));
