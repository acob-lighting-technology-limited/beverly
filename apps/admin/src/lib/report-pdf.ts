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
    financial: { field: 'revenueMinor', heading: 'Energy sales, day by day', money: true },
    general: { field: 'revenueMinor', heading: 'Energy sales, day by day', money: true },
    transactions: { field: 'purchaseCount', heading: 'Purchases, day by day', money: false },
    'vendors-wallets': { field: 'fundingMinor', heading: 'Money added to wallets, day by day', money: true },
    audit: { field: 'auditLogsCount', heading: 'Recorded actions, day by day', money: false },
    disputes: { field: 'refundMinor', heading: 'Money refunded, day by day', money: true },
};

/** The on-screen card wording, said the everyday way. Terms not listed here are kept as they are. */
const PLAIN: Record<string, string> = {
    'Delivered revenue': 'Energy sales delivered', 'Approved funding': 'Money added to wallets', 'Energy value': 'Energy sales before VAT', 'Funding inflow': 'Money added to wallets',
    'Settlement fees': 'Fees on settlements', 'Approved refunds': 'Money refunded', Transactions: 'Purchases', Failed: 'Failed purchases',
    'Success rate': 'Purchases that went through', 'Audit events': 'Recorded actions', 'High alerts': 'Serious security alerts',
    'Reconciliation mismatches': 'Records that do not match', Refunds: 'Money refunded',
    'Delivered token value': 'Before VAT', 'Delivered purchases only': 'From delivered purchases', 'Selected statuses only': 'Only the statuses chosen',
    'Failed purchases only': 'That did not go through', 'Delivered versus processed': 'Out of all purchases handled', 'Selected period': 'In these dates',
    'Created during period': 'New in these dates', 'Recorded control actions': 'Actions saved in the system', 'Recorded security activity': 'Saved by the system',
    'High and critical': 'High and very high risk', 'Actual approved amounts': 'Amounts that were approved',
};
const plain = (text: string) => PLAIN[text] ?? text.replace(/total requests$/, 'requests in all').replace(/runs$/, 'checks run');
const RECORDS: Record<string, string> = { purchase_orders: 'Purchases', funding_requests: 'Wallet top-ups', refunds: 'Refunds' };
const shortDay = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const friendlyPeriod = (period: string) => period.replace(/\d{4}-\d{2}-\d{2}/g, (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })).replace('|', '·');

export async function downloadReportPdf(input: ReportPdfInput) {
    const period = friendlyPeriod(input.period);
    const cards = input.kpis.slice(0, 6).map((card) => ({ ...card, label: plain(card.label), note: card.note ? plain(card.note) : card.note }));
    const ONE: Record<string, string> = { cases: 'case', requests: 'request', batches: 'batch', purchases: 'purchase' };
    const { family, money } = input;
    const counts = (heading: string, rows: CountRow[] = [], unit: string): ReportSection => ({
        type: 'share', heading, unit: ONE[unit], items: rows.map((r) => ({ label: label(r.key), value: `${number(r.count)} ${unit}`, pct: r.pct, count: r.count })),
    });
    const amounts = (heading: string, rows: MoneyRow[] = []): ReportSection => ({
        type: 'share', heading, items: rows.map((r) => ({ label: label(r.key), value: money(r.minor), pct: r.pct })),
    });
    const bars = (field: keyof Day, heading: string, isMoney: boolean): ReportSection => ({
        type: 'bars', heading,
        points: input.series.slice(-31).map((day) => ({ label: shortDay(day.date), value: Number(day[field]) || 0 })),
        // Whole naira on the axis; kobo there is noise.
        format: isMoney ? (v) => money(Math.round(v / 100) * 100).replace(/\.00$/, '') : number,
    });

    const trend = TREND[family];
    const entity = input.groupBy === 'vendor' ? 'Vendor' : input.groupBy === 'customer' ? 'Customer' : 'SiteID';
    const serious = (severity: string) => severity === 'critical' || severity === 'high';

    const breakdown: ReportSection[] = family === 'audit'
        ? [
            { type: 'table', heading: 'Most common actions', columns: ['Action', 'Times', 'Share of total'].map((header) => ({ header })), rows: (input.auditBreakdown ?? []).map((r) => [label(r.action), number(r.count), `${r.pct}%`]) },
            { type: 'share', heading: 'How serious the security alerts were', unit: 'alert', items: (input.securityBreakdown ?? []).map((r) => ({ label: label(r.severity), value: `${number(r.count)} alerts`, pct: r.pct, count: r.count, tone: serious(r.severity) ? 'danger' as const : undefined })) },
        ]
        : family === 'disputes'
            ? [counts('Where disputes stand', input.disputeRows, 'cases'), counts('Where refund requests stand', input.refundRows, 'requests')]
            : [
                {
                    type: 'ranking', heading: `Top ${entity === 'SiteID' ? 'sites' : `${entity.toLowerCase()}s`} by sales`,
                    items: input.entityBreakdowns.map((r) => ({ label: r.entityName, note: r.entityName === r.siteId ? undefined : r.siteId, value: money(r.revenueMinor), amount: r.revenueMinor })),
                },
                {
                    type: 'table', heading: `${entity} results by SiteID`,
                    columns: [{ header: 'SiteID' }, { header: entity }, { header: 'Purchases' }, { header: 'Delivered' }, { header: 'Success rate' }, { header: 'Sales', align: 'right', bar: true }],
                    rows: input.entityBreakdowns.map((r) => [r.siteId, r.entityName, number(r.purchaseCount), number(r.deliveredCount), `${Number(r.successRate || 0).toFixed(1)}%`, money(r.revenueMinor)]),
                },
                family === 'vendors-wallets' ? amounts('How money was added', input.fundingRows)
                    : family === 'financial' ? counts('Where settlements stand', input.settlementRows, 'batches')
                        : amounts('Who made the sales', input.actorRows),
                ...(family === 'transactions' || family === 'general' ? [counts('How purchases ended', input.statusRows, 'purchases')] : []),
            ];

    const DAILY: Record<ReportFamily, [string, (day: Day) => string][]> = {
        financial: [['Sales', (d) => money(d.revenueMinor)], ['Before VAT', (d) => money(d.energyRevenueMinor)], ['VAT', (d) => money(d.vatMinor)], ['Money added', (d) => money(d.fundingMinor)], ['Refunded', (d) => money(d.refundMinor)]],
        transactions: [['Purchases', (d) => number(d.purchaseCount)], ['Sales', (d) => money(d.revenueMinor)]],
        'vendors-wallets': [['Money added', (d) => money(d.fundingMinor)], ['Sales', (d) => money(d.revenueMinor)], ['New vendors', (d) => number(d.newVendors)]],
        audit: [['Recorded actions', (d) => number(d.auditLogsCount ?? 0)], ['Security alerts', (d) => number(d.securityEventsCount ?? 0)]],
        disputes: [['Approved refunds', (d) => money(d.refundMinor)], ['Purchases', (d) => number(d.purchaseCount)]],
        general: [['Sales', (d) => money(d.revenueMinor)], ['Purchases', (d) => number(d.purchaseCount)], ['Money added', (d) => money(d.fundingMinor)], ['Refunded', (d) => money(d.refundMinor)], ['New customers', (d) => number(d.newCustomers)]],
    };
    const sources = Object.entries(input.sources ?? {}).sort((a, b) => a[0].localeCompare(b[0]));

    await downloadBrandedPdf({
        title: input.title,
        kicker: 'Performance report',
        period,
        preparedBy: input.generatedBy,
        cover: true,
        headline: cards[0] ?? null,
        sections: [
            { type: 'kpis', heading: 'The main numbers', lede: cards[0] ? `${cards[0].label}: ${cards[0].value}` : undefined, items: cards, trend: input.series.slice(-31).map((day) => Number(day[trend.field]) || 0) },
            { type: 'notes', heading: 'What stands out', items: input.insights },
            bars(trend.field, trend.heading, trend.money),
            ...(family === 'audit' ? [bars('securityEventsCount', 'Security events, day by day', false)] : []),
            ...breakdown,
            { type: 'table', heading: 'Every day in detail', columns: [{ header: 'Date' }, ...DAILY[family].map(([header]) => ({ header, align: 'right' as const }))], rows: input.series.map((day) => [shortDay(day.date), ...DAILY[family].map(([, value]) => value(day))]) },
            { type: 'table', heading: 'Where these numbers come from', columns: [{ header: 'Records used' }, { header: 'How many' }], rows: sources.map(([key, count]) => [RECORDS[key] ?? label(key), number(Number(count))]) },
            { type: 'notes', items: ['These numbers come from approved records. Nothing is estimated.'] },
        ],
    }, `beverly-${family}-report-${new Date().toISOString().slice(0, 10)}.pdf`);
}
