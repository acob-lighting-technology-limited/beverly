/**
 * The branded gift report as a real PDF file, built on the server so it downloads like the Excel files (no pop-up or
 * print dialog). Numbers come from buildGiftReport. Uses the built-in Helvetica fonts, which cover Western European
 * text only; any other character is reduced to its base letter so a name can never make the download fail.
 */
import { readFile } from 'node:fs/promises';
import { PDFDocument, PageSizes, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { lagosTime, statusLabel, type WorkbookReport } from './gift-workbook.js';

const green = rgb(0.08, 0.5, 0.24), ink = rgb(0.06, 0.09, 0.16), muted = rgb(0.39, 0.45, 0.55), line = rgb(0.89, 0.91, 0.94), shade = rgb(0.95, 0.96, 0.98), red = rgb(0.72, 0.11, 0.11);
const [HEIGHT, WIDTH] = PageSizes.A4; // landscape
const MARGIN = 36;

export interface PdfReport extends WorkbookReport {
    complete: boolean;
    reconciliation: { balanced: boolean };
}

export async function buildCampaignPdf(report: PdfReport): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const supported = new Set(regular.getCharacterSet());
    const safe = (value: unknown) => [...String(value ?? '')].map((ch) => {
        if (supported.has(ch.codePointAt(0)!)) return ch;
        const base = ch.normalize('NFD').replace(/\p{M}/gu, '');
        return base && [...base].every((b) => supported.has(b.codePointAt(0)!)) ? base : /\s/.test(ch) ? ' ' : /\p{M}/u.test(ch) ? '' : '?';
    }).join('');
    const fit = (value: unknown, font: PDFFont, size: number, width: number) => {
        let text = safe(value);
        if (font.widthOfTextAtSize(text, size) <= width) return text;
        while (text && font.widthOfTextAtSize(`${text}...`, size) > width) text = text.slice(0, -1);
        return `${text}...`;
    };

    let page: PDFPage = doc.addPage([WIDTH, HEIGHT]);
    let y = HEIGHT - MARGIN;
    const write = (value: unknown, x: number, size = 9, font = regular, color = ink, width = WIDTH - MARGIN - x) =>
        page.drawText(fit(value, font, size, width), { x, y, size, font, color });
    const room = (needed: number, onNewPage?: () => void) => {
        if (y - needed >= MARGIN + 18) return;
        page = doc.addPage([WIDTH, HEIGHT]);
        y = HEIGHT - MARGIN;
        onNewPage?.();
    };

    // Header: logo (skipped if the asset is missing), title and when it was made.
    let textX = MARGIN;
    try {
        const logo = await doc.embedPng(await readFile(new URL('../emails/assets/beverly-logo.png', import.meta.url)));
        const size = logo.scaleToFit(40, 40);
        page.drawImage(logo, { x: MARGIN, y: y - size.height + 8, ...size });
        textX = MARGIN + size.width + 12;
    } catch { /* the report is still complete without the logo */ }
    const c = report.campaign;
    write('Beverly', textX, 10, bold, green);
    y -= 19; write(`${c.name}: gift report`, textX, 17, bold);
    y -= 14; write(`${c.occasion} · Generated ${lagosTime(report.generatedAt)} (Lagos time)`, textX, 9, regular, muted);
    y -= 12; page.drawLine({ start: { x: MARGIN, y }, end: { x: WIDTH - MARGIN, y }, thickness: 2, color: green });
    y -= 22;

    if (!report.reconciliation.balanced) { write('WARNING: status counts do not match the saved recipients. Do not circulate this report.', MARGIN, 10, bold, red); y -= 18; }
    else if (!report.complete) { write('This campaign had not finished when the report was made.', MARGIN, 10, bold, red); y -= 18; }

    const rows = report.recipients;
    const count = (list: typeof rows, status: string) => list.filter((r) => r.status === status).length;
    const kwhOf = (list: typeof rows) => Number(list.reduce((n, r) => n + (r.status === 'delivered' ? r.kwh ?? 0 : 0), 0).toFixed(3));
    const times = rows.filter((r) => r.status === 'delivered' && r.deliveredAt).map((r) => r.deliveredAt!).sort();
    const facts: Array<[string, string]> = [
        ['Delivered', `${count(rows, 'delivered')} of ${rows.length - count(rows, 'excluded')}`], ['kWh delivered', `${kwhOf(rows)} kWh`],
        ['Needs review', String(count(rows, 'review'))], ['Excluded', String(count(rows, 'excluded'))],
        ['First delivery', lagosTime(times[0]) || '—'], ['Last delivery', lagosTime(times.at(-1)) || '—'],
    ];
    const cell = (WIDTH - MARGIN * 2) / facts.length;
    facts.forEach(([label], i) => write(label.toUpperCase(), MARGIN + i * cell, 7, bold, muted, cell - 6));
    y -= 15; facts.forEach(([, value], i) => write(value, MARGIN + i * cell, 11, bold, ink, cell - 6));
    y -= 26;

    const table = (title: string, columns: Array<[string, number]>, body: unknown[][]) => {
        const head = () => {
            page.drawRectangle({ x: MARGIN, y: y - 5, width: WIDTH - MARGIN * 2, height: 17, color: shade });
            let x = MARGIN;
            for (const [name, width] of columns) { write(name, x + 4, 8, bold, muted, width - 8); x += width; }
            y -= 18;
        };
        room(60);
        write(title.toUpperCase(), MARGIN, 10, bold); y -= 18;
        head();
        for (const row of body) {
            room(15, head);
            let x = MARGIN;
            row.forEach((value, i) => { write(value, x + 4, 8.5, regular, ink, columns[i]![1] - 8); x += columns[i]![1]; });
            page.drawLine({ start: { x: MARGIN, y: y - 4 }, end: { x: WIDTH - MARGIN, y: y - 4 }, thickness: 0.5, color: line });
            y -= 15;
        }
        y -= 14;
    };

    const stations = [...new Set(rows.map((r) => r.stationId ?? 'No station'))].sort();
    table('By station', [['Station', 190], ['Meters', 90], ['Delivered', 90], ['Needs review', 100], ['Failed', 80], ['Excluded', 80], ['kWh', 139]],
        stations.map((id) => {
            const at = rows.filter((r) => (r.stationId ?? 'No station') === id);
            return [id, at.length, count(at, 'delivered'), count(at, 'review'), count(at, 'failed'), count(at, 'excluded'), kwhOf(at)];
        }));
    table('Notices', [['Channel', 190], ['Sent', 90], ['Failed', 90], ['No contact on file', 140]],
        (['sms', 'email'] as const).map((channel) => [channel === 'sms' ? 'SMS' : 'Email', ...['sent', 'failed', 'skipped_no_contact'].map((s) => rows.filter((r) => r[channel] === s).length)]));
    table('Meters', [['#', 34], ['Customer', 190], ['Meter number', 100], ['Station', 90], ['Status', 80], ['Delivered at', 115], ['kWh', 160]],
        [...rows].sort((a, b) => (a.stationId ?? '').localeCompare(b.stationId ?? '') || a.meterId.localeCompare(b.meterId))
            .map((r, i) => [i + 1, r.customerName || 'Name not on file', r.meterId, r.stationId ?? '', statusLabel(r.status), lagosTime(r.deliveredAt), r.status === 'delivered' ? r.kwh ?? 0 : '']));

    const pages = doc.getPages();
    pages.forEach((p, i) => p.drawText(`Confidential: Beverly Wallet operations. For internal use only.    Page ${i + 1} of ${pages.length}`, { x: MARGIN, y: 20, size: 7.5, font: regular, color: muted }));
    return Buffer.from(await doc.save());
}
