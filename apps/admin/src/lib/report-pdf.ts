/** The wallet analytics report: what goes in it. The layout lives in the shared Beverly report design. */
import { downloadBrandedPdf } from '@beverly/tokens/pdf-report-browser';
import type { ReportSection } from '@beverly/tokens/pdf-report';

export type ReportFamily = 'financial' | 'transactions' | 'vendors-wallets' | 'audit' | 'disputes' | 'general';

type Day = { date: string; revenueMinor: number; energyRevenueMinor: number; vatMinor: number; purchaseCount: number; fundingMinor: number; refundMinor: number; newCustomers: number; newVendors: number; auditLogsCount?: number; securityEventsCount?: number };
type CountRow = { key: string; count: number; pct: number };
type MoneyRow = { key: string; minor: number; pct: number };

export type ReportPdfInput = {
    family: ReportFamily;
    title: string;
    period: string;
    generatedBy: string;
    kpis: { label: string; value: string; note: string }[];
    series: Day[];
    statusRows: CountRow[];
    actorRows: MoneyRow[];
    stations: { station_id: string; count: number; revenueMinor: number }[];
    groupBy: 'site' | 'vendor' | 'customer';
    entityBreakdowns: {
        siteId: string; entityId: string; entityName: string; purchaseCount: number;
        deliveredCount: number; revenueMinor: number; successRate: number;
    }[];
    insights: string[];
    money: (minor: number) => string;
    auditBreakdown?: { action: string; count: number; pct: number }[];
    securityBreakdown?: { severity: string; count: number; pct: number }[];
    fundingRows?: MoneyRow[];
    fundingStatusRows?: CountRow[];
    disputeRows?: CountRow[];
    refundRows?: CountRow[];
    settlementRows?: CountRow[];
    sources?: Record<string, number>;
};

const number = (value: number) => Number(value || 0).toLocaleString('en-NG');
const label = (key: string) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Which daily figure leads each family's chart. */
const TREND: Record<ReportFamily, { field: keyof Day; heading: string; money: boolean }> = {
    financial: { field: 'revenueMinor', heading: 'Delivered revenue by day', money: true },
    general: { field: 'revenueMinor', heading: 'Delivered revenue by day', money: true },
    transactions: { field: 'purchaseCount', heading: 'Transaction volume by day', money: false },
    'vendors-wallets': { field: 'fundingMinor', heading: 'Successful funding by day', money: true },
    audit: { field: 'auditLogsCount', heading: 'Audit activity by day', money: false },
    disputes: { field: 'refundMinor', heading: 'Approved refunds by day', money: true },
};

export async function downloadReportPdf(input: ReportPdfInput) {
    const { family, money } = input;
    const counts = (heading: string, rows: CountRow[] = [], unit: string): ReportSection => ({
        type: 'share', heading, items: rows.map((r) => ({ label: label(r.key), value: `${number(r.count)} ${unit}`, pct: r.pct })),
    });
    const amounts = (heading: string, rows: MoneyRow[] = []): ReportSection => ({
        type: 'share', heading, items: rows.map((r) => ({ label: label(r.key), value: money(r.minor), pct: r.pct })),
    });
    const bars = (field: keyof Day, heading: string, isMoney: boolean): ReportSection => ({
        type: 'bars', heading,
        points: input.series.slice(-31).map((day) => ({ label: day.date.slice(5), value: Number(day[field]) || 0 })),
        // Whole naira on the axis; kobo there is noise.
        format: isMoney ? (v) => money(Math.round(v / 100) * 100).replace(/\.00$/, '') : number,
    });

    const trend = TREND[family];
    const entity = input.groupBy === 'vendor' ? 'Vendor' : input.groupBy === 'customer' ? 'Customer' : 'SiteID';
    const serious = (severity: string) => severity === 'critical' || severity === 'high';

    const breakdown: ReportSection[] = family === 'audit'
        ? [
            { type: 'table', heading: 'Top audit activities', columns: ['Action / operation', 'Occurrences', 'Share'].map((header) => ({ header })), rows: (input.auditBreakdown ?? []).map((r) => [label(r.action), number(r.count), `${r.pct}%`]) },
            { type: 'share', heading: 'Security severity distribution', items: (input.securityBreakdown ?? []).map((r) => ({ label: label(r.severity), value: `${number(r.count)} alerts`, pct: r.pct, tone: serious(r.severity) ? 'danger' as const : undefined })) },
        ]
        : family === 'disputes'
            ? [counts('Disputes by status', input.disputeRows, 'cases'), counts('Refund requests by status', input.refundRows, 'requests')]
            : [
                {
                    type: 'table', heading: `${entity} performance by SiteID`,
                    columns: [{ header: 'SiteID' }, { header: entity }, { header: 'Purchases' }, { header: 'Delivered' }, { header: 'Success' }, { header: 'Revenue', align: 'right' }],
                    rows: input.entityBreakdowns.map((r) => [r.siteId, r.entityName, number(r.purchaseCount), number(r.deliveredCount), `${Number(r.successRate || 0).toFixed(1)}%`, money(r.revenueMinor)]),
                },
                family === 'vendors-wallets' ? amounts('Funding by channel', input.fundingRows)
                    : family === 'financial' ? counts('Settlement states', input.settlementRows, 'batches')
                        : amounts('Revenue channels', input.actorRows),
                ...(family === 'transactions' || family === 'general' ? [counts('Outcome mix', input.statusRows, 'purchases')] : []),
            ];

    const DAILY: Record<ReportFamily, [string, (day: Day) => string][]> = {
        financial: [['Revenue', (d) => money(d.revenueMinor)], ['Energy', (d) => money(d.energyRevenueMinor)], ['VAT', (d) => money(d.vatMinor)], ['Funding', (d) => money(d.fundingMinor)], ['Refunds', (d) => money(d.refundMinor)]],
        transactions: [['Transactions', (d) => number(d.purchaseCount)], ['Revenue', (d) => money(d.revenueMinor)]],
        'vendors-wallets': [['Funding', (d) => money(d.fundingMinor)], ['Revenue', (d) => money(d.revenueMinor)], ['New vendors', (d) => number(d.newVendors)]],
        audit: [['Audit logs', (d) => number(d.auditLogsCount ?? 0)], ['Security alerts', (d) => number(d.securityEventsCount ?? 0)]],
        disputes: [['Approved refunds', (d) => money(d.refundMinor)], ['Purchases', (d) => number(d.purchaseCount)]],
        general: [['Revenue', (d) => money(d.revenueMinor)], ['Purchases', (d) => number(d.purchaseCount)], ['Funding', (d) => money(d.fundingMinor)], ['Refunds', (d) => money(d.refundMinor)], ['New customers', (d) => number(d.newCustomers)]],
    };
    const sources = Object.entries(input.sources ?? {}).sort((a, b) => a[0].localeCompare(b[0]));

    await downloadBrandedPdf({
        title: input.title,
        kicker: 'Executive performance report',
        period: input.period.replace('|', '·'),
        preparedBy: input.generatedBy,
        cover: true,
        sections: [
            { type: 'kpis', heading: 'Executive summary', items: input.kpis.slice(0, 6) },
            { type: 'notes', heading: 'Key findings', items: input.insights },
            bars(trend.field, trend.heading, trend.money),
            ...(family === 'audit' ? [bars('securityEventsCount', 'Security events by day', false)] : []),
            ...breakdown.map((section, index) => (index === 0 ? { ...section, newPage: true } : section)),
            { type: 'table', heading: 'Daily operational series', newPage: true, columns: [{ header: 'Date' }, ...DAILY[family].map(([header]) => ({ header, align: 'right' as const }))], rows: input.series.map((day) => [day.date, ...DAILY[family].map(([, value]) => value(day))]) },
            { type: 'table', heading: 'Data provenance', columns: [{ header: 'Source table' }, { header: 'Rows read' }], rows: sources.map(([key, count]) => [key, number(Number(count))]) },
            { type: 'notes', items: ['Figures are taken from approved operational records. No estimated fields are used in this PDF.'] },
        ],
    }, `beverly-${family}-report-${new Date().toISOString().slice(0, 10)}.pdf`);
}
