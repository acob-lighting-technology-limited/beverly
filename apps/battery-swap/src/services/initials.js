/** Up to two initials for the avatar beside a customer's name. */
export const initials = (name) => String(name ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0].toUpperCase()).join("") || "?";
