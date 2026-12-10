/**
 * Keeps a Wallet Admin or PUE tab honest when the sign-in changes in another tab.
 *
 * Every tab sends whatever token is in localStorage, but each tab remembers who signed in when it loaded.
 * So after a second account signs in elsewhere, an old tab still shows the first person's controls while
 * its requests run as the second: a Super Admin screen that answers "Missing permission".
 */
/** The account id (JWT `sub`) inside a token, or null when it cannot be read. */
export function tokenSubject(token) {
  try {
    const payload = JSON.parse(atob(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/**
 * What a signed-in tab should do now that the stored token is `token`.
 *   "reload"  signed out, or a different (or unreadable) account: start again as whoever is stored.
 *   "adopt"   the same account with a renewed token.
 * @param {string} userId the account this tab is showing
 * @param {string | null} token
 * @returns {"reload" | "adopt"}
 */
export function sessionChange(userId, token) {
  return token && tokenSubject(token) === userId ? "adopt" : "reload";
}
