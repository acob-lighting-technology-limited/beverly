"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");

process.env.SUPABASE_AUTH_ENABLED = "false";

const root = path.resolve(__dirname, "..");
const handler = require("../api/reference.js");
const { SPARKMETER_SITES, classifyLossRate } = require("../backend/src/services/energy-audit-service.js");
const { BASE_STATIONS, ORPHANED_METERS } = require("../backend/src/services/mesh-gateway-service.js");

function mockRequest({ url, method = "GET", headers = {}, body = {} }) {
  const payload = Buffer.from(JSON.stringify(body));
  const req = Readable.from([payload]);
  req.url = url;
  req.method = method;
  req.headers = {
    "content-type": "application/json",
    ...headers
  };
  return req;
}

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(key, val) {
      this.headers[key.toLowerCase()] = val;
      return this;
    },
    send(content) {
      this.body = typeof content === "string" ? JSON.parse(content) : content;
      return this;
    },
    json(content) {
      this.body = content;
      return this;
    },
    end(content) {
      if (content && !this.body) {
        try {
          this.body = JSON.parse(content);
        } catch {
          this.body = content;
        }
      }
      return this;
    }
  };
}

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    console.error(`✗ ${name}:`, err);
    process.exitCode = 1;
    throw err;
  }
}

async function main() {
  console.log("Starting Energy Audit & Mesh Gateway Architecture Verification...");

  // 1. Verify component files exist
  await runTest("EnergyAuditPage.vue exists and contains required Beverly tokens & ECharts", () => {
    const filePath = path.join(root, "src/components/analytics/EnergyAuditPage.vue");
    assert.ok(fs.existsSync(filePath), "EnergyAuditPage.vue must exist in src/components/analytics/");
    const content = fs.readFileSync(filePath, "utf8");
    assert.ok(content.includes("loadECharts"), "Must import loadECharts for dynamic rendering");
    assert.ok(content.includes("Totalizer Dispatch Energy"), "Must display Totalizer Dispatch Energy");
    assert.ok(content.includes("Billed / Customer Consumed"), "Must display Customer Consumed Energy");
    assert.ok(content.includes("Real-Time Line Loss Rate"), "Must display Real-Time Line Loss Rate");
    assert.ok(content.includes("Optimal Technical Loss"), "Must display Optimal Technical Loss badge");
    assert.ok(content.includes("Elevated Loss / Line Warning"), "Must display Elevated Loss / Line Warning badge");
    assert.ok(content.includes("Commercial Theft Alert / Illegal Bypass"), "Must display Commercial Theft Alert badge");
    assert.ok(content.includes("Feeder Audit & Loss Register"), "Must contain Feeder Audit Table");
    assert.ok(content.includes("badge-pulse") || content.includes("rating-badge--pulse"), "Must include pulsing animation badge for theft alerts");
  });

  await runTest("GatewayHealthPage.vue exists and contains Sub-GHz radio mesh & Base Station monitor", () => {
    const filePath = path.join(root, "src/components/mesh/GatewayHealthPage.vue");
    assert.ok(fs.existsSync(filePath), "GatewayHealthPage.vue must exist in src/components/mesh/");
    const content = fs.readFileSync(filePath, "utf8");
    assert.ok(content.includes("Sub-GHz"), "Must monitor Sub-GHz RF mesh");
    assert.ok(content.includes("Active Base Stations"), "Must display Base Station status");
    assert.ok(content.includes("Mesh Hop Distribution"), "Must display Mesh Hop Distribution");
    assert.ok(content.includes("RF Signal Quality"), "Must display RF Signal Quality Spectrum");
    assert.ok(content.includes("Orphaned Meters Surveillance"), "Must display Orphaned Meters section");
    assert.ok(content.includes("Backhaul Latency"), "Must track backhaul latency");
  });

  // 2. Verify Loss Rating Classifier
  await runTest("classifyLossRate classifies 0-5% as Optimal, 5-10% as Warning, >10% as Theft Alert", () => {
    const r1 = classifyLossRate(3.2);
    assert.equal(r1.code, "OPTIMAL");
    assert.equal(r1.label, "Optimal Technical Loss");
    assert.equal(r1.isTheftAlert, false);

    const r2 = classifyLossRate(5.0);
    assert.equal(r2.code, "OPTIMAL");

    const r3 = classifyLossRate(6.5);
    assert.equal(r3.code, "ELEVATED");
    assert.equal(r3.label, "Elevated Loss / Line Warning");
    assert.equal(r3.isTheftAlert, false);

    const r4 = classifyLossRate(10.0);
    assert.equal(r4.code, "ELEVATED");

    const r5 = classifyLossRate(10.1);
    assert.equal(r5.code, "THEFT_ALERT");
    assert.equal(r5.label, "Commercial Theft Alert / Illegal Bypass");
    assert.equal(r5.isTheftAlert, true);

    const r6 = classifyLossRate(15.65);
    assert.equal(r6.code, "THEFT_ALERT");
    assert.equal(r6.isTheftAlert, true);
  });

  // 3. Energy audit: only stored readings count; no calibrated baselines.
  await runTest("HTTP /api/oem/analytics/energy-audit reports no invented energy", async () => {
    const req = mockRequest({ url: "/api/oem/analytics/energy-audit", method: "GET" });
    const res = mockResponse();
    await handler(req, res);
    assert.equal(res.statusCode, 200, "Should return HTTP 200");
    const data = res.body.data;
    assert.ok(data.summary, "Data must include summary");
    for (const s of data.sites) {
      if (!s.hasLiveData) {
        assert.equal(s.dispatchedKwh, 0, "Site without readings must not show baseline energy");
        assert.equal(s.consumedKwh, 0);
        assert.equal(s.lastAuditAt, null);
      }
    }
    assert.deepEqual(data.hourlyTrend, [], "No synthetic hourly curve");
    assert.ok(data.flowBalance && data.flowBalance.breakdown, "flowBalance shape preserved");
  });

  // 4. Mesh gateway: no source connected => empty and flagged unavailable.
  await runTest("HTTP /api/oem/mesh/gateway-status returns no invented gateways", async () => {
    const req = mockRequest({ url: "/api/oem/mesh/gateway-status", method: "GET" });
    const res = mockResponse();
    await handler(req, res);
    assert.equal(res.statusCode, 200, "Should return HTTP 200");
    const data = res.body.data;
    assert.equal(data.summary.totalGateways, 0);
    assert.equal(data.summary.unavailable, true);
    assert.deepEqual(data.gateways, []);
    assert.deepEqual(data.orphanedMeters, []);
  });

  console.log("All Energy Audit & Mesh Gateway tests passed successfully!");
}

main().catch((e) => {
  console.error("Test failed:", e);
  process.exit(1);
});
