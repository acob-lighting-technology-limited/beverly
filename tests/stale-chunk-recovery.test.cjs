"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

(async () => {
  for (const file of ["vercel.json", "vercel.preview.json"]) {
    const { rewrites } = JSON.parse(read(file));
    const at = (source) => rewrites.findIndex((rule) => rule.source === source);
    const rootAssets = at("/assets/:file*");
    const portalAssets = at("/:portal(wallet|wallet-admin|wallet-vendor|wallet-customer|pue)/assets/:file*");
    const firstPage = rewrites.findIndex((rule) => rule.destination.endsWith("/index.html"));
    for (const index of [rootAssets, portalAssets]) {
      assert.ok(index >= 0, `${file} must route missing build assets`);
      assert.equal(rewrites[index].destination, "/api/missing-asset");
      assert.ok(index < firstPage, `${file}: missing assets must be handled before any SPA fallback`);
    }
    assert.ok(at("/assets/beverly-logo.png") < rootAssets, `${file}: the email logo must keep its own route`);
  }

  const headers = {};
  const response = { setHeader: (name, value) => { headers[name] = value; }, end() {} };
  require("../api/missing-asset.js")({}, response);
  assert.equal(response.statusCode, 404);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.doesNotMatch(headers["Content-Type"], /html/);

  const { isChunkLoadError } = await import(pathToFileURL(path.join(root, "packages/tokens/chunk-recovery.js")).href);
  for (const message of [
    "Failed to fetch dynamically imported module: https://x/assets/Dashboard-a.js",
    "error loading dynamically imported module: https://x/assets/Dashboard-a.js",
    "Importing a module script failed.",
    "'text/html' is not a valid JavaScript MIME type.",
    "Unable to preload CSS for /assets/Dashboard-a.css",
  ]) assert.ok(isChunkLoadError(new TypeError(message)), message);
  for (const other of [new TypeError("Failed to fetch"), new Error("Invalid email or password."), null, undefined]) {
    assert.equal(isChunkLoadError(other), false);
  }

  for (const app of ["admin", "customer", "vendor"]) {
    assert.match(read(`apps/${app}/src/router/index.ts`), /installChunkRecovery\(router/, `${app} router must recover stale chunks`);
    assert.match(read(`apps/${app}/src/App.vue`), /<ChunkLoadNotice/, `${app} must show the manual refresh notice`);
    assert.match(read(`apps/${app}/src/views/Login.vue`), /isChunkLoadError/, `${app} login must not show raw module errors`);
  }
  console.log("stale chunk recovery contract passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
