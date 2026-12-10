import assert from "node:assert/strict";
import { test } from "node:test";
import { SETUP_TOKEN_KEY, takeSetupToken } from "../src/services/setup-token.mjs";

const memory = () => {
  const items = new Map();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, v), removeItem: (k) => items.delete(k) };
};
const jwt = (exp) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;

test("a reload keeps the token after it leaves the address bar", () => {
  const storage = memory();
  const token = jwt(2000);
  assert.equal(takeSetupToken(`#access_token=${token}&type=recovery`, storage, 1000), token);
  assert.equal(takeSetupToken("", storage, 1000), token);
});

test("an expired token is dropped", () => {
  const storage = memory();
  storage.setItem(SETUP_TOKEN_KEY, jwt(1));
  assert.equal(takeSetupToken("", storage, 5000), "");
  assert.equal(storage.getItem(SETUP_TOKEN_KEY), null);
});

test("a used link with no held token gives nothing", () => {
  assert.equal(takeSetupToken("#error=access_denied&error_code=otp_expired", memory()), "");
});
