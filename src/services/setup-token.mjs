/**
 * The invite link hands over a one-time token in the URL fragment. It is taken
 * out of the address bar at once, so it is also held for this tab: a reload (or
 * the app updating itself) must not read as an expired invitation.
 */
export const SETUP_TOKEN_KEY = "beverly.staff.setup_token";

export function isSetupTokenExpired(token, now = Date.now()) {
  try {
    const part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(part));
    return typeof exp === "number" && exp * 1000 <= now;
  } catch {
    return false; // Unreadable here; the server still decides.
  }
}

/** Token from the link, else the one this tab already holds. Empty when neither is usable. */
export function takeSetupToken(hash, storage, now = Date.now()) {
  const fromLink = new URLSearchParams(String(hash).replace(/^#/, "")).get("access_token");
  const token = fromLink || storage.getItem(SETUP_TOKEN_KEY) || "";
  if (!token || isSetupTokenExpired(token, now)) {
    storage.removeItem(SETUP_TOKEN_KEY);
    return "";
  }
  storage.setItem(SETUP_TOKEN_KEY, token);
  return token;
}
