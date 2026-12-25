/**
 * Excel files for a gift campaign: the full meter report, and the per-station list a vendor uses to tell customers.
 * Both come from buildGiftReport, so their numbers match the board and the PDF. Meter numbers are written as text
 * (no scientific notation, no lost leading zeros) and every value is a plain cell value, never a formula.
 * A gift token is never written to either file.
 */
import ExcelJS from 'exceljs';
import type { GiftReportRecipient } from './gift-report.js';

export interface WorkbookReport {
    generatedAt: string;
    campaign: { name: string; occasion: string; status: string; kwhPerMeter: number; startedAt: string | null; finishedAt: string | null };
    recipients: GiftReportRecipient[];
}

const STATUS_LABEL: Record<string, string> = {
    queued: 'Not sent yet', claimed: 'Starting', sending: 'Sending', delivered: 'Delivered',
    failed: 'Failed', review: 'Needs review', excluded: 'Excluded',
};
const NOTICE_LABEL: Record<string, string> = {
    not_sent: 'Not sent', queued: 'Queued', sent: 'Sent', failed: 'Failed',
    skipped_no_contact: 'No contact on file', channel_disabled: 'Channel off',
};

const lagos = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const lagosTime = (iso: string | null | undefined): string => (iso ? lagos.format(new Date(iso)) : '');

export const statusLabel = (status: string) => STATUS_LABEL[status] ?? status;
const words = (code: string | null) => {
    const text = String(code ?? '').replace(/^([a-z_]+):\s*/, (_m, c: string) => `${c.replace(/_/g, ' ')}: `).replace(/_/g, ' ').trim();
    return text ? text[0]!.toUpperCase() + text.slice(1) : '';
};
const customer = (name: string | null) => name?.trim() || 'Name not on file';
const byStationThenName = (a: GiftReportRecipient, b: GiftReportRecipient) =>
    (a.stationId ?? '').localeCompare(b.stationId ?? '') || customer(a.customerName).localeCompare(customer(b.customerName)) || a.meterId.localeCompare(b.meterId);

interface Column { header: string; width: number; value: (r: GiftReportRecipient, index: number) => string | number; numFmt?: string }

function addSheet(book: ExcelJS.Workbook, name: string, title: string, facts: Array<[string, string | number]>, columns: Column[], rows: GiftReportRecipient[]) {
    const sheet = book.addWorksheet(name, { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    sheet.columns = columns.map((c) => ({ width: c.width }));
    sheet.addRow([title]).font = { bold: true, size: 15, color: { argb: 'FF14532D' } };
    for (const [label, value] of facts) {
        const row = sheet.addRow([label, value]);
        row.getCell(1).font = { bold: true, color: { argb: 'FF475569' } };
        sheet.mergeCells(row.number, 2, row.number, Math.min(4, columns.length));
        row.getCell(2).alignment = { horizontal: 'left' };
    }
    sheet.addRow([]);
    const head = sheet.addRow(columns.map((c) => c.header));
    head.eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } };
        cell.alignment = { vertical: 'middle', wrapText: true };
    });
    rows.forEach((r, i) => {
        const row = sheet.addRow(columns.map((c) => c.value(r, i)));
        row.eachCell({ includeEmpty: true }, (cell, col) => {
            cell.border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
            cell.alignment = { vertical: 'top', wrapText: true };
            const fmt = columns[col - 1]?.numFmt;
            if (fmt) cell.numFmt = fmt;
        });
    });
    if (!rows.length) sheet.addRow(['No meters to list.']);
    sheet.views = [{ state: 'frozen', ySplit: head.number }];
    sheet.autoFilter = { from: { row: head.number, column: 1 }, to: { row: head.number + rows.length, column: columns.length } };
    sheet.pageSetup.printTitlesRow = `${head.number}:${head.number}`;
    return sheet;
}

const number: Column = { header: 'S/N', width: 16, value: (_r, i) => i + 1 };
const meter: Column = { header: 'Meter number', width: 18, value: (r) => r.meterId, numFmt: '@' };
const name: Column = { header: 'Customer', width: 30, value: (r) => customer(r.customerName) };
const station: Column = { header: 'Station', width: 16, value: (r) => r.stationId ?? '' };
const kwh: Column = { header: 'kWh received', width: 14, value: (r) => (r.status === 'delivered' ? r.kwh ?? 0 : 0), numFmt: '0.00' };

const totalKwh = (rows: GiftReportRecipient[]) => Number(rows.reduce((n, r) => n + (r.status === 'delivered' ? r.kwh ?? 0 : 0), 0).toFixed(3));

async function toBuffer(book: ExcelJS.Workbook): Promise<Buffer> {
    return Buffer.from(await book.xlsx.writeBuffer());
}

/** Delivered meters only, for the given stations: what a vendor needs to tell customers. */
export async function buildVendorWorkbook(report: WorkbookReport, stationIds: string[]): Promise<Buffer> {
    const rows = report.recipients.filter((r) => r.status === 'delivered' && stationIds.includes(r.stationId ?? '')).sort(byStationThenName);
    const book = new ExcelJS.Workbook();
    book.creator = 'Beverly';
    addSheet(book, 'Gifted meters', `${report.campaign.name}: meters that received a gift`, [
        ['Occasion', report.campaign.occasion],
        ['Station', stationIds.join(', ')],
        ['Meters', rows.length],
        ['Total kWh', totalKwh(rows)],
        ['Generated', `${lagosTime(report.generatedAt)} (Lagos time)`],
        ['What to do', 'Tell each customer their meter has been credited. No token or payment is needed.'],
    ], [number, name, meter, station, kwh,
        { header: 'Date credited', width: 20, value: (r) => lagosTime(r.deliveredAt) },
        { header: 'Customer told? (tick)', width: 20, value: () => '' },
    ], rows);
    return toBuffer(book);
}

/** Every meter in the campaign with what happened to it, plus a per-station summary. */
export async function buildCampaignWorkbook(report: WorkbookReport): Promise<Buffer> {
    const rows = [...report.recipients].sort(byStationThenName);
    const c = report.campaign;
    const count = (status: string) => rows.filter((r) => r.status === status).length;
    const book = new ExcelJS.Workbook();
    book.creator = 'Beverly';
    addSheet(book, 'All meters', `${c.name}: gift report`, [
        ['Occasion', c.occasion], ['Campaign status', words(c.status)], ['kWh per meter', c.kwhPerMeter],
        ['Meters', rows.length], ['Delivered', count('delivered')], ['Needs review', count('review')], ['Failed', count('failed')], ['Excluded', count('excluded')],
        ['Total kWh delivered', totalKwh(rows)], ['Started', lagosTime(c.startedAt)], ['Finished', lagosTime(c.finishedAt)],
        ['Generated', `${lagosTime(report.generatedAt)} (Lagos time)`],
    ], [number, name, meter, station,
        { header: 'Status', width: 14, value: (r) => STATUS_LABEL[r.status] ?? words(r.status) },
        { header: 'Pilot', width: 8, value: (r) => (r.pilot ? 'Yes' : 'No') },
        kwh,
        { header: 'Sent', width: 20, value: (r) => lagosTime(r.dispatchedAt) },
        { header: 'Delivered', width: 20, value: (r) => lagosTime(r.deliveredAt) },
        { header: 'Provider receipt', width: 18, value: (r) => r.receipt ?? '', numFmt: '@' },
        { header: 'Attempts', width: 10, value: (r) => r.attempts },
        { header: 'Reason', width: 36, value: (r) => (r.status === 'delivered' ? '' : words(r.note)) },
        { header: 'SMS', width: 18, value: (r) => NOTICE_LABEL[r.sms] ?? words(r.sms) },
        { header: 'Email', width: 18, value: (r) => NOTICE_LABEL[r.email] ?? words(r.email) },
    ], rows);

    const stations = [...new Set(rows.map((r) => r.stationId ?? 'No station'))];
    const summary = book.addWorksheet('By station');
    summary.columns = ['Station', 'Meters', 'Delivered', 'Needs review', 'Failed', 'Excluded', 'kWh delivered'].map((header) => ({ header, width: 16 }));
    summary.getRow(1).font = { bold: true };
    for (const id of stations) {
        const at = rows.filter((r) => (r.stationId ?? 'No station') === id);
        const n = (status: string) => at.filter((r) => r.status === status).length;
        summary.addRow([id, at.length, n('delivered'), n('review'), n('failed'), n('excluded'), totalKwh(at)]);
    }
    return toBuffer(book);
}
