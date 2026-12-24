import assert from "node:assert/strict";
import { test } from "node:test";
import { beverlyCallDialHref, dialableNumber } from "../apps/battery-swap/src/services/beverly-call-link.js";

test("dial links carry the number in the fragment only", () => {
  const href = beverlyCallDialHref("https://call.example/", "0803 123 4567", "Ada Obi");
  const url = new URL(href);
  assert.equal(url.search, "");
  assert.equal(new URLSearchParams(url.hash.slice(1)).get("dial"), "+2348031234567");
  assert.equal(new URLSearchParams(url.hash.slice(1)).get("name"), "Ada Obi");
});

test("unusable numbers give no link", () => {
  for (const raw of [null, "", "12345", "javascript:alert(1)"]) assert.equal(dialableNumber(raw), null);
  assert.equal(beverlyCallDialHref(null, "08031234567"), null);
});
