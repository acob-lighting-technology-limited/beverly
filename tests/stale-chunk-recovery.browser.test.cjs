"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const dist = path.resolve(__dirname, "..", "dist", "wallet-admin");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const user = { id: "staff-1", email: "staff@example.test", full_name: "Test Staff", role: "super-admin", password_reset_required: false };

// Served over HTTP, not intercepted in the browser: these calls race page reloads, and a lost reply would
// leave the app waiting on /admin/me. Other data calls fail cleanly instead of returning a shape no API sends.
function apiReply(pathname) {
  if (pathname.endsWith("/auth/password-login")) return { access_token: "test-token", user };
  if (pathname.endsWith("/mfa/status")) return { enrolled: false, verified: false };
  if (pathname.endsWith("/admin/me")) return { user, permissions: ["wallet.dashboard.view"] };
  return null;
}

/** state.dashboard: "ok" | "missing" (404) | "html" (the old SPA-fallback behaviour) */
function startServer(state) {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) {
      const body = apiReply(pathname);
      response.writeHead(body ? 200 : 503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return response.end(JSON.stringify(body ?? { error: "unavailable", message: "Unavailable" }));
    }
    const requested = path.resolve(dist, pathname.replace(/^\/wallet-admin\/?/, "") || "index.html");
    const exists = requested.startsWith(dist) && fs.existsSync(requested) && fs.statSync(requested).isFile();
    const isDashboard = /\/assets\/Dashboard-[^/]+\.js$/.test(pathname);
    if (request.headers["sec-fetch-dest"] === "document") state.pageLoads += 1;
    if ((isDashboard && state.dashboard === "missing") || (!exists && pathname.includes("/assets/"))) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      return response.end("Asset not found");
    }
    const file = exists && !(isDashboard && state.dashboard === "html") ? requested : path.join(dist, "index.html");
    response.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function openLogin(browser, base, serviceWorkers) {
  const context = await browser.newContext({ serviceWorkers });
  const page = await context.newPage();
  await page.goto(`${base}/wallet-admin/login?reason=session_timeout`);
  await page.locator('input[type="password"]').waitFor();
  return { context, page };
}

async function signIn(page) {
  await page.locator('input[type="email"]').fill(user.email);
  await page.locator('input[type="password"]').fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

// Longer than the app's own 20s request limit, so a slow call is not reported as a failed recovery.
async function onDashboard(page) {
  try {
    await page.locator(".bw-shell aside.bw-sidebar").waitFor({ state: "attached", timeout: 30000 });
    assert.equal(new URL(page.url()).pathname, "/wallet-admin/");
  } catch (error) {
    const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "(unreadable)");
    console.error("Dashboard did not open:", page.url(), JSON.stringify(text.slice(0, 300)));
    throw error;
  }
}

(async () => {
  assert.ok(fs.existsSync(path.join(dist, "index.html")), "Build wallet-admin before running this browser test.");
  const state = { dashboard: "ok", pageLoads: 0 };
  const server = await startServer(state);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(edge) ? { executablePath: edge } : {}) });
  try {
    // 1. A deployment removed the chunk: signing in still lands on the dashboard.
    {
      const { context, page } = await openLogin(browser, base, "block");
      state.dashboard = "missing";
      page.on("framenavigated", () => { state.dashboard = "ok"; });
      await signIn(page);
      await onDashboard(page);
      assert.equal(await page.getByTestId("chunk-load-notice").count(), 0);
      await context.close();
    }

    // 2. The chunk stays missing: reloads stop, and the notice offers a retry that works.
    {
      const { context, page } = await openLogin(browser, base, "block");
      state.dashboard = "missing";
      state.pageLoads = 0;
      await signIn(page);
      await page.getByTestId("chunk-load-notice").waitFor({ timeout: 15000 });
      assert.equal(state.pageLoads, 2, "exactly two automatic reloads");
      await page.waitForTimeout(1500);
      assert.equal(state.pageLoads, 2, "automatic reloads must not loop");
      state.dashboard = "ok";
      await page.getByTestId("btn-chunk-load-refresh").click();
      await onDashboard(page);
      await context.close();
    }

    // 3. The service worker precached index.html in place of the chunk.
    {
      state.dashboard = "html";
      const { context, page } = await openLogin(browser, base, "allow");
      await page.waitForFunction(async () => {
        if (!navigator.serviceWorker.controller) return false;
        for (const name of await caches.keys()) {
          for (const entry of await (await caches.open(name)).keys()) {
            if (/\/assets\/Dashboard-[^/]+\.js/.test(entry.url)) return true;
          }
        }
        return false;
      }, null, { timeout: 30000 });
      state.dashboard = "ok";
      await signIn(page);
      await onDashboard(page);
      assert.ok(await page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration())), "the service worker must stay registered for push");
      await context.close();
    }
    console.log("stale chunk recovery browser test passed");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
