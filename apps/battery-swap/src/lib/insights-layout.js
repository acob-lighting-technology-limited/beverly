const INSIGHTS_LAYOUT_KEY = "beverly.pue.insightsLayout";

export const INSIGHTS_LAYOUTS = [
  { id: "overview", label: "Overview" },
  { id: "trends", label: "Trends" },
  { id: "operations", label: "Operations" },
];

export function isInsightsLayout(layout) {
  return INSIGHTS_LAYOUTS.some(({ id }) => id === layout);
}

export function readInsightsLayout(workspace) {
  try {
    const saved = localStorage.getItem(`${INSIGHTS_LAYOUT_KEY}.${workspace}`);
    if (isInsightsLayout(saved)) return saved;
  } catch {}
  return "overview";
}

export function saveInsightsLayout(workspace, layout) {
  try { localStorage.setItem(`${INSIGHTS_LAYOUT_KEY}.${workspace}`, layout); } catch {}
}
