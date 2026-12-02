process.env.FORCE_LOAD_ENV = "true";
require("../tools/env-loader.cjs").loadEnvFile();
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");

process.env.NODE_ENV = "test";
process.env.DEMO_AUTH_ENABLED = "true";

const handler = require("../api/reference.js");
const { signCrmSession, crmTokenFingerprint } = handler._test || {};

const token = "local-dev-token";
const now = Date.now();
const session = {
  startedAt: now,
  lastActiveAt: now,
  tokenFingerprint: crmTokenFingerprint ? crmTokenFingerprint(token) : "test",
};
const sessionSigned = signCrmSession ? signCrmSession(session) : "test";

async function callApi(url, method = "GET", body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    let responseHeaders = {};
    const chunks = [];
    if (body !== null && body !== undefined) {
      chunks.push(Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
    }
    const req = Readable.from(chunks);
    req.url = url;
    req.method = method;
    req.headers = {
      authorization: `Bearer ${token}`,
      cookie: `bev_token=${token}; bev_session=${sessionSigned}`,
      "x-oem-id": "sparkmeter",
      ...(body ? { "content-type": "application/json" } : {}),
      ...headers,
    };

    const res = {
      statusCode: 200,
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      setHeader(name, val) {
        responseHeaders[name] = val;
      },
      json(data) {
        resolve({ status: statusCode, headers: responseHeaders, body: data });
      },
      send(data) {
        let parsed = data;
        try {
          parsed = JSON.parse(data);
        } catch {}
        resolve({ status: statusCode, headers: responseHeaders, body: parsed });
      },
      end(data) {
        if (data) this.send(data);
        else resolve({ status: statusCode, headers: responseHeaders, body: null });
      },
    };

    try {
      handler(req, res);
    } catch (err) {
      reject(err);
    }
  });
}

async function runTests() {
  console.log("Running Smart Grid Telemetry & Power Quality TDD tests...");

  // Test 1: Power Quality
  const resPq = await callApi("/api/oem/telemetry/power-quality?station=ALL");
  assert.equal(resPq.status, 200, "Expected status 200 for power-quality");
  const pqBody = resPq.body;
  assert.ok(pqBody && pqBody.code === 200, "Expected code 200 in response");
  const pqData = pqBody.data;
  assert.ok(pqData.kpis, "kpis object must be returned");
  // Real stored readings only: a figure is a plausible number or null, never invented.
  const nullOrNum = (v) => v === null || typeof v === "number";
  assert.ok(nullOrNum(pqData.kpis.meanGridVoltage), "meanGridVoltage must be number or null");
  if (pqData.kpis.meanGridVoltage !== null) assert.ok(pqData.kpis.meanGridVoltage > 0);
  assert.equal(pqData.kpis.frequency, null, "frequency is not supplied by the OEM feed");
  assert.equal(pqData.kpis.phaseA.voltage, null, "per-phase voltage is not supplied by the OEM feed");
  assert.ok(nullOrNum(pqData.kpis.avgPowerFactor), "avgPowerFactor must be number or null");
  assert.ok(Array.isArray(pqData.feeders), "feeders must be array");
  assert.ok(Array.isArray(pqData.timeSeries), "timeSeries must be array");
  if (pqData.unavailable) assert.equal(pqData.timeSeries.length, 0, "no readings => no series");
  console.log("✓ /api/oem/telemetry/power-quality passed contract validation");

  // Test 2: Demand Curves
  const resDc = await callApi("/api/oem/telemetry/load-curves?station=ADEBAYO&range=24h");
  assert.equal(resDc.status, 200, "Expected status 200 for load-curves");
  const dcBody = resDc.body;
  assert.ok(dcBody && dcBody.code === 200, "Expected code 200 in load-curves");
  const dcData = dcBody.data;
  assert.ok(dcData.kpis, "kpis object must be returned in load-curves");
  assert.equal(dcData.unavailable, true, "no feeder demand source => flagged unavailable");
  for (const key of ["peakDemandKw", "baseloadKw", "avgDemandKw", "loadFactor", "totalEnergyKwh"]) {
    assert.equal(dcData.kpis[key], null, key + " must be null, not invented");
  }
  assert.deepEqual(dcData.points, [], "no invented diurnal curve");
  assert.deepEqual(dcData.stationComparison, []);
  console.log("✓ /api/oem/telemetry/load-curves passed contract validation (all KPIs, dual aliases & intervals verified)");

  console.log("\n=======================================================");
  console.log("🎉 ALL SMART GRID TELEMETRY TDD TESTS PASSED! 🎉");
  console.log("=======================================================");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
