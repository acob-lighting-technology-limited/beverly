/**
 * Builds the link that opens Beverly Call with a customer ready to dial.
 *
 * The number travels in the URL fragment, which browsers never send to a server,
 * so it stays out of access logs. Beverly Call fills its dial pad and waits for
 * the agent to press Call; a link alone never places a call.
 */
export function dialableNumber(raw) {
  const compact = String(raw ?? "").replace(/[\s()-]/g, "");
  if (/^0\d{10}$/.test(compact)) return `+234${compact.slice(1)}`;
  if (/^234\d{10}$/.test(compact)) return `+${compact}`;
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

export function beverlyCallDialHref(base, phone, name) {
  const number = dialableNumber(phone);
  if (!base || !number) return null;
  const params = new URLSearchParams({ dial: number });
  if (name) params.set("name", String(name).slice(0, 80));
  return `${String(base).split("#")[0]}#${params}`;
}
