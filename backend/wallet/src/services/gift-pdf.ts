/**
 * The branded gift report as a real PDF file, built on the server so it downloads like the Excel files. Numbers come
 * from buildGiftReport; the design is the shared Beverly report design.
 */
import { readFile } from 'node:fs/promises';
import { buildReportPdf } from '@beverly/tokens/pdf-report';
import { loadReportFonts } from '@beverly/tokens/pdf-report-node';
import { lagosTime, statusLabel, type WorkbookReport } from './gift-workbook.js';

export interface PdfReport extends WorkbookReport {
    complete: boolean;
    reconciliation: { balanced: boolean };
}

/** The report is still complete without a logo, so a missing asset never fails the download. */
const asset = (name: string) => readFile(new URL(`../emails/assets/${name}`, import.meta.url)).catch(() => null);

export async function buildCampaignPdf(report: PdfReport): Promise<Buffer> {
    const c = report.campaign;
    const rows = report.recipients;
    const count = (list: typeof rows, status: string) => list.filter((r) => r.status === status).length;
    const kwhOf = (list: typeof rows) => Number(list.reduce((n, r) => n + (r.status === 'delivered' ? r.kwh ?? 0 : 0), 0).toFixed(3));
    const times = rows.filter((r) => r.status === 'delivered' && r.deliveredAt).map((r) => r.deliveredAt!).sort();
    const delivered = count(rows, 'delivered');
    const eligible = rows.length - count(rows, 'excluded');
    const stations = [...new Set(rows.map((r) => r.stationId ?? 'No station'))].sort();
    const inStation = (id: string) => rows.filter((r) => (r.stationId ?? 'No station') === id);
    const warning = !report.reconciliation.balanced
        ? 'The totals do not match the saved meter list. Do not share this report.'
        : !report.complete ? 'This campaign had not finished when the report was made.' : '';
    const [fonts, logo, coverLogo] = await Promise.all([loadReportFonts(), asset('beverly-lockup.png'), asset('beverly-lockup-light.png')]);

    const bytes = await buildReportPdf({
        title: `${c.name}: gift report`,
        kicker: 'Energy gift',
        subtitle: c.occasion,
        preparedBy: 'Beverly Wallet operations',
        cover: true,
        headline: { label: 'Energy gifted', value: `${kwhOf(rows)} kWh`, note: `${delivered} of ${eligible} eligible meters delivered` },
        fonts,
        logo,
        coverLogo,
        generatedAt: new Date(report.generatedAt),
        sections: [
            ...(warning ? [{ type: 'callout' as const, text: warning, tone: 'danger' as const }] : []),
            {
                type: 'kpis', heading: 'The main numbers',
                lede: `${delivered} of ${eligible} eligible meters received their energy gift.${count(rows, 'review') ? ` ${count(rows, 'review')} still ${count(rows, 'review') === 1 ? 'needs' : 'need'} review.` : ''}`,
                items: [
                    { label: 'Delivered', value: `${delivered} of ${eligible}`, note: eligible ? `${Math.round((delivered / eligible) * 1000) / 10}% of eligible meters` : 'No eligible meters' },
                    { label: 'kWh delivered', value: `${kwhOf(rows)} kWh` },
                    { label: 'Needs review', value: String(count(rows, 'review')), note: 'Waiting for our team to check' },
                    { label: 'Left out', value: String(count(rows, 'excluded')) },
                    { label: 'First delivery', value: lagosTime(times[0]) || '—' },
                    { label: 'Last delivery', value: lagosTime(times.at(-1)) || '—' },
                ],
            },
            {
                type: 'share', heading: 'Did the gifts arrive?', unit: 'meter',
                items: ['delivered', 'review', 'failed', 'excluded'].filter((s) => count(rows, s)).map((s) => ({ label: statusLabel(s), value: `${count(rows, s)} meters`, count: count(rows, s), pct: Math.round((count(rows, s) / rows.length) * 1000) / 10, ...(s === 'failed' ? { tone: 'danger' as const } : {}) })),
            },
            {
                type: 'table', heading: 'By station',
                columns: ['Station', 'Meters', 'Delivered', 'Needs review', 'Failed', 'Left out', 'kWh'].map((header) => ({ header })),
                rows: stations.map((id) => {
                    const at = inStation(id);
                    return [id, at.length, count(at, 'delivered'), count(at, 'review'), count(at, 'failed'), count(at, 'excluded'), kwhOf(at)];
                }),
                totals: ['Total', rows.length, delivered, count(rows, 'review'), count(rows, 'failed'), count(rows, 'excluded'), kwhOf(rows)],
            },
            {
                type: 'table', heading: 'Messages to customers',
                columns: ['Sent by', 'Sent', 'Failed', 'No number or email'].map((header) => ({ header })),
                rows: (['sms', 'email'] as const).map((channel) => [channel === 'sms' ? 'SMS' : 'Email', ...['sent', 'failed', 'skipped_no_contact'].map((s) => rows.filter((r) => r[channel] === s).length)]),
            },
            {
                type: 'table', heading: 'Every meter', groupBy: 3, summary: 'All meters in this gift, grouped by station.',
                columns: ['#', 'Customer', 'Meter number', 'Station', 'Status', 'Delivered at', 'kWh'].map((header) => ({ header, ...(header === 'Meter number' ? { align: 'left' as const } : {}) })),
                rows: [...rows].sort((a, b) => (a.stationId ?? '').localeCompare(b.stationId ?? '') || a.meterId.localeCompare(b.meterId))
                    .map((r, i) => [i + 1, r.customerName || 'Name not on file', r.meterId, r.stationId ?? '', statusLabel(r.status), lagosTime(r.deliveredAt), r.status === 'delivered' ? r.kwh ?? 0 : '']),
            },
        ],
    });
    return Buffer.from(bytes);
}
