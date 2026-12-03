const PORTALS = [
  { key: "crm", label: "Beverly CRM", override: "VITE_CRM_URL", dev: "http://localhost:9311/", prod: "/" },
  { key: "staff_wallet", label: "Wallet Admin", override: "VITE_ADMIN_URL", dev: "http://localhost:5175/", prod: "/wallet-admin/" },
  { key: "pue", label: "Beverly PUE", override: "VITE_BATTERY_SWAP_URL", dev: "http://localhost:5177/", prod: "/pue/" },
  { key: "call", label: "Beverly Call", override: "VITE_BEVERLY_CALL_URL", dev: "https://beverly-call.vercel.app/", prod: "https://beverly-call.vercel.app/" },
];

function configuredPortalHref(value) {
  if (typeof value !== "string") return undefined;
  const href = value.trim();
  if (href.includes("\\") || /[\r\n\t]/.test(href)) return undefined;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  try {
    const url = new URL(href);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}

export function staffPortalDestinations(current, grants, env = {}) {
  if (!Array.isArray(grants)) return [];
  return PORTALS.filter(({ key }) => key !== current && grants.includes(key)).map(({ key, label, override, dev, prod }) => {
    return { key, label, href: configuredPortalHref(env[override]) ?? (env.DEV ? dev : prod) };
  });
}
