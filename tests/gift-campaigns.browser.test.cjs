"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

/** Walks the built gift screens against synthetic API responses only. No real meter is contacted. */
async function main() {
  const { preview } = await import("vite");
  const root = path.resolve(__dirname, "..");
  const server = await preview({
    root: path.join(root, "apps/admin"), base: "/wallet-admin/",
    configFile: path.join(root, "apps/admin/vite.config.ts"),
    preview: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(edge) ? { executablePath: edge } : {}) });
  try {
    const perms = ["gift.campaigns.view", "gift.campaigns.create", "gift.campaigns.approve", "gift.campaigns.dispatch", "gift.reports.export"];
    const me = { id: "approver-1", role: "finance", full_name: "Approver", password_reset_required: false };
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.addInitScript(([user, permissions]) => {
      localStorage.setItem("beverly.staff.access_token", "synthetic-browser-token");
      localStorage.setItem("beverly.staff.user", JSON.stringify(user));
      localStorage.setItem("beverly.staff.permissions", JSON.stringify(permissions));
    }, [me, perms]);

    const ID = "11111111-1111-4111-8111-111111111111";
    const HASH = "abcdef0123456789abcdef0123456789";
    const summary = { included: 3, excluded: 1, exclusionReasons: { no_tariff: 1 }, notInScope: 0, estimatedTotalKwh: 15, estimatedTotalMinor: 525000,
      byStation: { "ST-1": { meters: 3, kwh: 15 } }, pilotMeterIds: ["M1", "M2", "M3"], reach: { smsContactable: 1, emailContactable: 0, nameUnknown: 2 }, notifyMode: "none" };
    const campaign = { id: ID, name: "Christmas test", occasion: "Christmas", status: "pending_approval", audience_source: "purchased_recently", station_scope: "all", station_ids: [],
      kwh_per_meter: 5, max_total_kwh: 100, estimated_total_kwh: 15, funding_source: "beverly_marketing", notify_mode: "none", pilot_size: 3, scheduled_at: null,
      dry_run_at: "2026-12-22T10:00:00Z", dry_run_hash: HASH, dry_run_summary: summary, created_by: "maker-1", approved_by: null, created_at: "2026-12-22T09:00:00Z" };
    const calls = [];
    let dispatcher = { installed: false, lastRunAt: null, lastError: null, ageSeconds: null };
    const recipients = [
      { id: "r1", meter_id: "M1", customer_name: "Ada Test", station_id: "ST-1", status: "delivered", is_pilot: true, attempts: 1, dispatched_at: "2026-12-22T11:00:00Z", delivered_at: "2026-12-22T11:00:20Z", units_kwh: 5, last_error: null, exclusion_reason: null, sms_status: "none", email_status: "none", provider_receipt_ref: "task:1" },
      { id: "r2", meter_id: "M2", customer_name: null, station_id: "ST-1", status: "review", is_pilot: true, attempts: 3, dispatched_at: null, delivered_at: null, units_kwh: null, last_error: "meter_offline: offline", exclusion_reason: null, sms_status: "none", email_status: "none", provider_receipt_ref: null },
    ];

    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname !== "127.0.0.1") return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      const p = url.pathname;
      if (p.endsWith("/admin/me")) return json({ user: me, permissions: perms });
      if (req.method() === "POST" && p.includes(`/gifts/campaigns/${ID}/`)) {
        const action = p.split("/").pop();
        calls.push({ action, body: req.postDataJSON() });
        if (action === "vendor-email") return json({ ok: true, result: { sent: 1, skipped: 0, failed: [] } });
        if (action === "approve") { campaign.status = "approved"; campaign.approved_by = me.id; }
        if (action === "pilot") { /* unreachable: path ends with start */ }
        if (action === "start") campaign.status = "pilot_running";
        if (action === "exclude") { const r = recipients.find((x) => x.id === req.postDataJSON().recipientId); r.status = "excluded"; r.exclusion_reason = "staff_excluded"; }
        return json({ ok: true, campaign });
      }
      if (p.endsWith(`/gifts/campaigns/${ID}/board`)) {
        return json({ ok: true, dispatcher, campaign: { id: ID, name: campaign.name, status: campaign.status },
          analytics: { total: 2, counts: { delivered: 1, review: 1 }, byStation: { "ST-1": { delivered: 1, review: 1 } }, kwhDelivered: 5, lastDeliveredAt: "2026-12-22T11:00:20Z", deliveredPercent: 50, perMinute: 1, etaMinutes: 3, failureReasons: { meter_offline: 1 } },
          recipients: { items: recipients, total: 2, limit: 25, offset: 0 }, lastEventId: 4 });
      }
      if (p.endsWith(`/gifts/campaigns/${ID}/report.pdf`)) return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.7 synthetic" });
      if (p.endsWith(`/gifts/campaigns/${ID}/report`)) {
        return json({ ok: true, report: { generatedAt: "2026-12-22T12:00:00Z", complete: true, campaign: {}, stations: {}, recipients: [], reconciliation: { statusCountsTotal: 0, recipientsSaved: 0, balanced: true },
          summary: { recipients: 2, excluded: 0, delivered: 1, review: 1, kwhDelivered: 5, firstDeliveredAt: null, lastDeliveredAt: null, sms: { sent: 0, failed: 0, noContact: 0 }, email: { sent: 0, failed: 0, noContact: 0 } } } });
      }
      if (p.endsWith(`/gifts/campaigns/${ID}/vendor-email`)) {
        return json({ ok: true, plan: { vendors: [{ vendorId: "v1", vendorName: "Alpha", email: "alpha@v.test", stations: ["ST-1"], meters: 1, alreadySent: false }], vendorsWithoutEmail: [], stationsWithoutVendor: [] } });
      }
      if (p.endsWith(`/gifts/campaigns/${ID}`)) return json({ ok: true, campaign });
      if (p.endsWith("/gifts/campaigns")) return json({ ok: true, items: [campaign] });
      return json({});
    });

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const base = `http://127.0.0.1:${server.httpServer.address().port}/wallet-admin`;

    // List
    await page.goto(`${base}/gifts`, { waitUntil: "networkidle" });
    await page.getByTestId("gift-table").waitFor();
    assert.match(await page.getByTestId("gift-table").innerText(), /Christmas test/);
    assert.match(await page.getByTestId("gift-table").innerText(), /Awaiting approval/i);

    // Detail: dry-run review is shown and the maker/checker rule holds for this user.
    await page.getByRole("link", { name: "Christmas test" }).click();
    await page.getByTestId("gift-dryrun").waitFor();
    assert.equal((await page.getByTestId("gift-included").innerText()).trim(), "3");
    assert.match(await page.getByTestId("gift-dryrun").innerText(), /No tariff on record: 1/i);
    assert.equal(await page.getByTestId("gift-board").count(), 0, "no live board before approval");

    // Approve sends the exact reviewed hash.
    await page.getByTestId("gift-action-approve").click();
    await page.getByRole("button", { name: "Approve", exact: true }).last().click();
    await page.getByText("Approved.").waitFor();
    assert.deepEqual(calls.find((c) => c.action === "approve").body, { reviewedHash: HASH });
    assert.match(await page.getByTestId("gift-status").innerText(), /Approved/i);

    // Pilot start, then the live board shows names, meters and the failure reason.
    await page.getByTestId("gift-action-pilot-start").click();
    await page.getByRole("button", { name: "Start pilot", exact: true }).last().click();
    await page.getByTestId("gift-board").waitFor();
    assert.equal((await page.getByTestId("gift-delivered").innerText()).trim(), "1");
    const table = await page.getByTestId("gift-recipients").innerText();
    assert.match(table, /Ada Test/i);
    assert.match(table, /Name not on file/i);
    assert.match(table, /Meter offline/i);
    assert.equal(await page.getByTestId("gift-action-kill").count(), 1, "stop control is available while live");

    // A live campaign explains itself when nothing is driving dispatch.
    await page.getByTestId("gift-dispatcher-warning").waitFor();
    assert.match(await page.getByTestId("gift-dispatcher-warning").innerText(), /migration has not been applied/i);
    dispatcher = { installed: true, lastRunAt: null, lastError: null, ageSeconds: null };
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await page.getByTestId("gift-dispatcher-warning").innerText(), /has not run once yet/i);
    dispatcher = { installed: true, lastRunAt: "2026-12-22T11:00:00Z", lastError: "gift lease failed: boom", ageSeconds: 20 };
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await page.getByTestId("gift-dispatcher-warning").innerText(), /last run failed: gift lease failed: boom/i);
    dispatcher = { installed: true, lastRunAt: "2026-12-22T11:00:00Z", lastError: null, ageSeconds: 900 };
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await page.getByTestId("gift-dispatcher-warning").innerText(), /stalled: the scheduler last ran 15 min ago/i);
    dispatcher = { installed: true, lastRunAt: "2026-12-22T11:00:00Z", lastError: null, ageSeconds: 20 };
    await page.reload({ waitUntil: "networkidle" });
    await page.getByTestId("gift-board").waitFor();
    assert.equal(await page.getByTestId("gift-dispatcher-warning").count(), 0, "no warning when the scheduler is healthy");
    assert.equal(await page.getByTestId("gift-report").count(), 0, "no report until the run ends");

    // Finished campaign: the PDF opens with content, and vendors are only emailed after a preview is confirmed.
    campaign.status = "completed";
    await page.reload({ waitUntil: "networkidle" });
    await page.getByTestId("gift-report").waitFor();
    let popups = 0;
    page.on("popup", () => { popups += 1; });
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("gift-report-pdf").click()]);
    assert.match(download.suggestedFilename(), /^gift-report-.*\.pdf$/);
    assert.equal(popups, 0, "the report downloads without a pop-up");
    await page.getByTestId("gift-vendor-email").click();
    await page.getByTestId("gift-vendor-email-list").waitFor();
    assert.match(await page.getByTestId("gift-vendor-email-list").innerText(), /Alpha \(alpha@v\.test\): 1 meter/);
    assert.equal(calls.filter((c) => c.action === "vendor-email").length, 0, "nothing is sent by previewing");
    await page.getByRole("button", { name: "Send 1 email", exact: true }).click();
    await page.getByText("Sent 1 vendor email(s).").waitFor();
    assert.equal(calls.filter((c) => c.action === "vendor-email").length, 1);

    // Pilot review: only a held or failed pilot meter can be excluded, and only with a reason.
    campaign.status = "pilot_review";
    await page.reload({ waitUntil: "networkidle" });
    await page.getByTestId("gift-recipients").waitFor();
    assert.equal(await page.getByTestId("gift-exclude-M1").count(), 0, "a delivered meter cannot be excluded");
    await page.getByTestId("gift-exclude-M2").click();
    await page.getByTestId("gift-reason").waitFor();
    assert.equal(await page.getByRole("button", { name: "Exclude meter", exact: true }).last().isDisabled(), true, "a reason is required");
    await page.getByTestId("gift-reason").fill("Meter key is out of sync");
    await page.getByRole("button", { name: "Exclude meter", exact: true }).last().click();
    await page.waitForFunction(() => /Excluded by staff/i.test(document.querySelector('[data-testid="gift-recipients"]')?.textContent ?? ""));
    const excludeCall = calls.filter((c) => c.action === "exclude").at(-1);
    assert.deepEqual(excludeCall.body, { recipientId: "r2", reason: "Meter key is out of sync" });
    assert.equal(await page.getByTestId("gift-exclude-M2").count(), 0, "no second exclude on the same meter");

    // The maker cannot approve their own campaign.
    campaign.status = "pending_approval"; campaign.created_by = me.id;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByTestId("gift-action-approve").waitFor();
    assert.equal(await page.getByTestId("gift-action-approve").isDisabled(), true);

    assert.deepEqual(errors, [], "no uncaught page errors");
    console.log(JSON.stringify({ status: "gift campaigns browser test passed" }));
  } finally {
    await browser.close();
    await new Promise((resolve) => server.httpServer.close(resolve));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
