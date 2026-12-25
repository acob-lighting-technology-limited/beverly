"use strict";
// Gift downloads must reach the browser byte for byte. The catch-all gateway used to send a CSV with .json(), which
// turned the whole file into one quoted line.
const assert = require("node:assert/strict");
const fs = require("node:fs");

const { walletResult } = require("../api/reference.js")._test;

const csv = "Meter,Customer\r\n1,Ada\r\n";
const file = walletResult(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"a.csv\"" }, Buffer.from(csv));
assert.equal(file.body.toString("utf8"), csv);
assert.equal(file.file.disposition, "attachment; filename=\"a.csv\"");

const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0xfe]);
const xlsx = walletResult(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, bytes);
assert(xlsx.body.equals(bytes), "binary files are untouched");

assert.deepEqual(walletResult(403, { "content-type": "application/json; charset=utf-8" }, Buffer.from('{"error":"x"}')), { status: 403, body: { error: "x" } });

for (const config of ["vercel.json", "vercel.preview.json"]) {
  const { rewrites } = JSON.parse(fs.readFileSync(config, "utf8"));
  const gifts = rewrites.findIndex((r) => r.source === "/api/v1/gifts/:path*");
  assert(gifts >= 0 && gifts < rewrites.findIndex((r) => r.source === "/api/:path*"), `${config} sends gift routes to the wallet function`);
}
console.log(JSON.stringify({ status: "gift file passthrough passed" }));
