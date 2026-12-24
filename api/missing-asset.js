"use strict";

// vercel.json sends build assets here only when no file matched. Without a real
// 404 the SPA fallback returned index.html as a 200, which browsers reject as a
// module and service workers could precache in place of the script.
module.exports = function missingAsset(_req, res) {
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end("Asset not found");
};
