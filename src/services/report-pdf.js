/** The CRM operations report: what goes in it. The layout lives in the shared Beverly report design. */
import { downloadBrandedPdf } from "@beverly/tokens/pdf-report-browser";

const MONEY_CHARTS = ["revenue", "wallet", "transactions", "settlement"];

const naira = (minor) => `₦${Math.round((Number(minor) || 0) / 100).toLocaleString("en-NG")}`;
const count = (value) => Number(value || 0).toLocaleString("en-NG");

/** The same figures the on-screen chart shows: a split by label for audit and disputes, a series otherwise. */
export function chartSections(family, chartData = []) {
  if (!chartData.length) return [];
  const point = (row, key) => ({ label: String(row.label || row.date || ""), value: Number(row[key]) || 0 });
  if (family === "audit" || family === "disputes") {
    const total = chartData.reduce((sum, row) => sum + (Number(row.value) || 0), 0) || 1;
    return [{
      type: "share",
      heading: "How it splits",
      items: chartData.map((row) => ({ label: String(row.label || ""), value: count(row.value), count: Number(row.value) || 0, pct: Math.round(((Number(row.value) || 0) / total) * 100) }))
    }];
  }
  const format = MONEY_CHARTS.includes(family) ? naira : count;
  const series = family === "settlement" ? [["Purchases by period", "purchases"], ["Funding by period", "funding"]] : [["Over time", "value"]];
  return series.map(([heading, key]) => ({ type: "bars", heading, format, points: chartData.slice(-31).map((row) => point(row, key)) }));
}

export function downloadReportPdf(input) {
  const cell = (column, row) => (typeof column.value === "function" ? column.value(row) : row[column.key]);
  return downloadBrandedPdf({
    title: input.title,
    kicker: "Performance report",
    period: String(input.period || "").replace("|", "·"),
    preparedBy: "Beverly CRM",
    cover: true,
    headline: input.kpis?.[0] ? { label: input.kpis[0].label, value: String(input.kpis[0].value) } : null,
    sections: [
      {
        type: "kpis",
        heading: "The main numbers",
        lede: input.kpis?.[0] ? `${input.kpis[0].label} came to ${input.kpis[0].value} in these dates.` : undefined,
        items: (input.kpis || []).slice(0, 6).map((kpi) => ({
          label: kpi.label,
          value: String(kpi.value),
          note: kpi.delta == null ? undefined : `${kpi.delta >= 0 ? "Up" : "Down"} ${Math.abs(kpi.delta)}% on the previous period`
        }))
      },
      { type: "notes", heading: "What stands out", items: input.insights || [] },
      ...chartSections(input.family, input.chartData),
      {
        type: "table",
        heading: "Full list",
        columns: input.columns.map((column) => ({ header: column.label })),
        rows: (input.rows || []).map((row) => input.columns.map((column) => String(cell(column, row) ?? "—")))
      }
    ]
  }, input.filename || `beverly-crm-${input.family}-report-${new Date().toISOString().slice(0, 10)}.pdf`);
}
