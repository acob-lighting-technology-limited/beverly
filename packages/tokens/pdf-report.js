/**
 * The one Beverly PDF report design, used by every branded report (browser and server). Callers describe the content;
 * this file owns the layout. Always light: a report is a document to print and forward, not a screen.
 */

const INK = [13, 30, 25];
const MUTED = [97, 111, 106];
const GREEN = [21, 128, 61];
const DEEP = [8, 33, 26];
const BRASS = [178, 143, 84];
const HAIR = [218, 226, 222];
const TINT = [246, 248, 247];
const WHITE = [255, 255, 255];
const PALE = [176, 199, 189];
const DANGER = [176, 45, 45];
const SERIES = [GREEN, [13, 71, 55], BRASS, [106, 168, 128], MUTED, DANGER];

const PORTRAIT = [595.28, 841.89];
const MARGIN = 46;
const BOTTOM = 58;

/** Helvetica cannot encode every character; reduce to base letters rather than fail. The naira sign is drawn by hand. */
function makeSafe(font) {
    const supported = new Set(font.getCharacterSet());
    return (value) => [...String(value ?? '')
        .replace(/[↑▲]/g, '+').replace(/[↓▼]/g, '-').replace(/→/g, 'to').replace(/[\r\n\t]+/g, ' ').normalize('NFC')]
        .map((char) => {
            if (char === '₦' || supported.has(char.codePointAt(0))) return char;
            const base = char.normalize('NFKD').replace(/\p{M}/gu, '');
            return [...base].every((c) => supported.has(c.codePointAt(0))) ? base : '?';
        }).join('');
}

const NUMERIC = /^[-+]?\(?(₦|NGN\s?)?[-+]?[\d,]+(\.\d+)?\)?\s?(%|kWh)?$/i;
/** Long bare digit strings are identifiers (meters, phones), which read better left-aligned. */
function isNumericColumn(rows, index) {
    const values = rows.map((row) => String(row[index] ?? '').trim()).filter((v) => v && v !== '—' && v !== '-');
    return values.length > 0 && values.every((v) => NUMERIC.test(v) && !/^\d{7,}$/.test(v));
}

export async function buildReportPdf(options) {
    const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
    const {
        title, kicker = 'Operations report', subtitle = '', period = '', preparedBy = '', cover = false,
        sections = [], logo = null, coverLogo = null, ribbon = null, generatedAt = new Date(),
    } = options;
    const widest = Math.max(0, ...sections.map((s) => (s.type === 'table' ? s.columns.length : 0)));
    const landscape = options.orientation ? options.orientation === 'landscape' : widest > 6;
    const [W, H] = landscape ? [PORTRAIT[1], PORTRAIT[0]] : PORTRAIT;
    const CONTENT = W - MARGIN * 2;

    const doc = await PDFDocument.create();
    doc.setTitle(String(title));
    doc.setAuthor('Beverly');
    doc.setCreator('Beverly');
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const safe = makeSafe(regular);
    const embed = async (bytes) => {
        if (!bytes) return null;
        try { return await doc.embedPng(bytes); } catch { return null; }
    };
    const logoImage = await embed(logo);
    const coverImage = await embed(coverLogo);
    const stamp = `${generatedAt.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} WAT`;

    const color = (c) => rgb(c[0] / 255, c[1] / 255, c[2] / 255);
    let page;
    let y;

    const widthOf = (value, size, font = regular, tracking = 0) => font.widthOfTextAtSize(value.replace(/₦/g, 'N'), size) + tracking * value.length;
    const text = (value, x, baseline, { size = 9, font = regular, ink = INK, align = 'left', tracking = 0 } = {}) => {
        const clean = safe(value);
        let cursor = align === 'right' ? x - widthOf(clean, size, font, tracking) : x;
        const draw = (part) => {
            const chunks = tracking ? [...part] : [part];
            for (const chunk of chunks) {
                if (!chunk) continue;
                page.drawText(chunk, { x: cursor, y: baseline, size, font, color: color(ink) });
                cursor += font.widthOfTextAtSize(chunk, size) + tracking;
            }
        };
        clean.split('₦').forEach((part, index) => {
            if (index > 0) {
                const n = font.widthOfTextAtSize('N', size);
                page.drawText('N', { x: cursor, y: baseline, size, font, color: color(ink) });
                for (const at of [0.27, 0.45]) {
                    page.drawLine({ start: { x: cursor - size * 0.04, y: baseline + size * at }, end: { x: cursor + n + size * 0.04, y: baseline + size * at }, thickness: size * 0.055, color: color(ink) });
                }
                cursor += n + tracking;
            }
            draw(part);
        });
    };
    const rect = (x, bottom, width, height, fill) => page.drawRectangle({ x, y: bottom, width, height, color: color(fill) });
    const rule = (x1, at, x2, ink = HAIR, thickness = 0.6) => page.drawLine({ start: { x: x1, y: at }, end: { x: x2, y: at }, thickness, color: color(ink) });

    /** Word wrap; words longer than the column (ids, emails) are broken so nothing is cut off. */
    const wrap = (value, width, size, font = regular) => {
        const lines = [];
        let line = '';
        for (const word of safe(value).split(' ').filter(Boolean)) {
            const next = line ? `${line} ${word}` : word;
            if (widthOf(next, size, font) <= width) { line = next; continue; }
            if (line) lines.push(line);
            line = '';
            for (const char of word) {
                if (line && widthOf(line + char, size, font) > width) { lines.push(line); line = ''; }
                line += char;
            }
        }
        if (line) lines.push(line);
        return lines.length ? lines : [''];
    };

    const seasonRibbon = (at) => {
        if (!ribbon?.length) return;
        let x = 0;
        for (let i = 0; x < W; i = (i + 1) % ribbon.length) {
            const { color: hex, weight } = ribbon[i];
            rect(x, at, Math.min(weight, W - x), 3, [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)));
            x += weight;
        }
    };
    const drawLogo = (image, x, top, maxHeight, maxWidth, fallbackInk) => {
        if (!image) { text('BEVERLY', x, top - 13, { size: 13, font: bold, ink: fallbackInk, tracking: 2 }); return; }
        const scale = Math.min(maxHeight / image.height, maxWidth / image.width);
        page.drawImage(image, { x, y: top - image.height * scale, width: image.width * scale, height: image.height * scale });
    };

    const addPage = () => {
        page = doc.addPage([W, H]);
        rect(0, H - 6, W, 6, DEEP);
        seasonRibbon(H - 9);
        drawLogo(logoImage, MARGIN, H - 24, 26, 130, DEEP);
        text(title.length > 70 ? `${title.slice(0, 68)}…` : title, W - MARGIN, H - 35, { size: 8.5, font: bold, align: 'right' });
        text(period || kicker, W - MARGIN, H - 46, { size: 7.5, ink: MUTED, align: 'right' });
        rule(MARGIN, H - 60, W - MARGIN);
        y = H - 84;
    };
    const room = (height) => { if (y - height < BOTTOM) { addPage(); return true; } return false; };

    if (cover) {
        page = doc.addPage([W, H]);
        rect(0, 0, W, H, DEEP);
        rect(0, 0, W, H * 0.27, [6, 26, 21]);
        rule(0, H * 0.27, W, BRASS, 1.2);
        seasonRibbon(H - 3);
        drawLogo(coverImage ?? logoImage, MARGIN, H - 52, 40, 190, WHITE);
        text(kicker.toUpperCase(), MARGIN, H * 0.66, { size: 9, font: bold, ink: BRASS, tracking: 2.4 });
        let at = H * 0.66 - 40;
        for (const line of wrap(title, CONTENT * 0.9, 34, bold)) { text(line, MARGIN, at, { size: 34, font: bold, ink: WHITE }); at -= 40; }
        if (subtitle) for (const line of wrap(subtitle, CONTENT * 0.8, 12)) { text(line, MARGIN, at, { size: 12, ink: PALE }); at -= 17; }
        rect(MARGIN, at - 8, 42, 2.5, BRASS);
        const facts = [['Reporting period', period || 'As at generation'], ['Prepared by', preparedBy || 'Beverly'], ['Generated', stamp], ['Classification', 'Confidential · Internal use only']];
        facts.forEach(([label, value], index) => {
            const x = MARGIN + (index % 2) * (CONTENT / 2);
            const top = H * 0.27 - 44 - Math.floor(index / 2) * 56;
            text(label.toUpperCase(), x, top, { size: 7, font: bold, ink: BRASS, tracking: 1.2 });
            wrap(value, CONTENT / 2 - 18, 10).slice(0, 2).forEach((line, i) => text(line, x, top - 16 - i * 13, { size: 10, ink: WHITE }));
        });
        addPage();
    } else {
        addPage();
        text(kicker.toUpperCase(), MARGIN, y, { size: 7.5, font: bold, ink: GREEN, tracking: 1.8 });
        y -= 28;
        for (const line of wrap(title, CONTENT, 23, bold)) { text(line, MARGIN, y, { size: 23, font: bold }); y -= 27; }
        const byline = [subtitle, period, `Generated ${stamp}`, preparedBy && `Prepared by ${preparedBy}`].filter(Boolean).join('  ·  ');
        for (const line of wrap(byline, CONTENT, 8.5)) { text(line, MARGIN, y + 6, { size: 8.5, ink: MUTED }); y -= 12; }
        rect(MARGIN, y + 4, 34, 2, BRASS);
        y -= 18;
    }

    const heading = (label, needed = 60) => {
        if (!label) return;
        room(needed + 30);
        y -= 6;
        rect(MARGIN, y - 1, 3, 11, GREEN);
        text(label, MARGIN + 11, y, { size: 11.5, font: bold });
        y -= 20;
    };

    const kpis = (items) => {
        const perRow = Math.min(items.length, landscape ? 4 : 3) || 1;
        const gap = 10;
        const width = (CONTENT - gap * (perRow - 1)) / perRow;
        const height = items.some((item) => item.note) ? 62 : 50;
        items.forEach((item, index) => {
            const column = index % perRow;
            if (column === 0) room(height);
            const x = MARGIN + column * (width + gap);
            rect(x, y - height, width, height, TINT);
            rect(x, y - 1.5, width, 1.5, GREEN);
            text(String(item.label).toUpperCase(), x + 11, y - 17, { size: 6.8, font: bold, ink: MUTED, tracking: 0.7 });
            let size = 17;
            while (size > 9 && widthOf(safe(item.value), size, bold) > width - 22) size -= 1;
            text(item.value, x + 11, y - 38, { size, font: bold, ink: item.tone === 'danger' ? DANGER : INK });
            if (item.note) text(wrap(item.note, width - 22, 7)[0], x + 11, y - 52, { size: 7, ink: MUTED });
            if (column === perRow - 1 || index === items.length - 1) y -= height + gap;
        });
        y -= 8;
    };

    const table = ({ columns, rows, totals, empty = 'No records for this period.' }) => {
        if (!rows.length) { room(30); text(empty, MARGIN, y - 4, { ink: MUTED }); y -= 30; return; }
        const size = columns.length > 9 ? 6.8 : columns.length > 6 ? 7.6 : 8.4;
        const pad = columns.length > 9 ? 4 : 6;
        const cells = rows.map((row) => columns.map((_, i) => String(row[i] ?? '')));
        const right = columns.map((column, i) => (column.align ? column.align === 'right' : isNumericColumn(cells, i)));
        // Share the width by what each column actually holds, so names get room and counts stay narrow.
        const natural = columns.map((column, i) => Math.min(190, Math.max(
            widthOf(safe(String(column.header).toUpperCase()), size - 0.8, bold),
            ...cells.slice(0, 200).map((row) => widthOf(safe(row[i]), size)),
            totals ? widthOf(safe(totals[i] ?? ''), size, bold) : 0,
        ) + pad * 2 + 2));
        const sum = natural.reduce((a, b) => a + b, 0);
        let widths;
        if (sum <= CONTENT) widths = natural.map((w) => w * (CONTENT / sum));
        else {
            // Keep the narrow columns whole and wrap only the wide ones.
            const fair = CONTENT / columns.length;
            const fixed = natural.filter((w) => w <= fair).reduce((a, b) => a + b, 0);
            const flexible = natural.filter((w) => w > fair).reduce((a, b) => a + b, 0);
            widths = natural.map((w) => (w <= fair ? w : w * ((CONTENT - fixed) / flexible)));
        }
        const left = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((a, b) => a + b, 0));
        const line = size + 3.2;
        const drawCells = (lines, font, ink, top) => lines.forEach((cell, i) => cell.forEach((value, j) => text(
            value, right[i] ? left[i] + widths[i] - pad : left[i] + pad, top - 5 - size - j * line, { size, font, ink, align: right[i] ? 'right' : 'left' },
        )));
        const header = () => {
            const lines = columns.map((column, i) => wrap(String(column.header).toUpperCase(), widths[i] - pad * 2, size - 0.8, bold));
            const height = Math.max(...lines.map((cell) => cell.length)) * line + 10;
            rect(MARGIN, y - height, CONTENT, height, DEEP);
            lines.forEach((cell, i) => cell.forEach((value, j) => text(
                value, right[i] ? left[i] + widths[i] - pad : left[i] + pad, y - 5 - size - j * line, { size: size - 0.8, font: bold, ink: WHITE, align: right[i] ? 'right' : 'left' },
            )));
            y -= height;
        };
        room(70);
        header();
        cells.forEach((row, index) => {
            const lines = row.map((value, i) => wrap(value, widths[i] - pad * 2, size).slice(0, 12));
            const height = Math.max(...lines.map((cell) => cell.length)) * line + 8;
            if (room(height)) header();
            if (index % 2 === 1) rect(MARGIN, y - height, CONTENT, height, TINT);
            drawCells(lines, regular, INK, y);
            y -= height;
            rule(MARGIN, y, W - MARGIN, HAIR, 0.4);
        });
        if (totals) {
            if (room(line + 12)) header();
            rule(MARGIN, y, W - MARGIN, DEEP, 1.2);
            drawCells(columns.map((_, i) => [safe(totals[i] ?? '')]), bold, INK, y);
            y -= line + 10;
            rule(MARGIN, y, W - MARGIN, DEEP, 0.6);
        }
        y -= 22;
    };

    const bars = ({ points, format = (v) => v.toLocaleString('en-NG') }) => {
        if (!points.length || !points.some((p) => p.value)) { room(30); text('No activity in this period.', MARGIN, y - 4, { ink: MUTED }); y -= 30; return; }
        const height = 130;
        room(height + 34);
        const max = Math.max(...points.map((p) => p.value), 1);
        const axis = 62;
        const plot = CONTENT - axis;
        const base = y - height;
        for (const step of [0, 0.25, 0.5, 0.75, 1]) {
            rule(MARGIN + axis, base + height * step, W - MARGIN);
            text(format(Math.round(max * step)), MARGIN + axis - 8, base + height * step - 2.5, { size: 6.5, ink: MUTED, align: 'right' });
        }
        const slot = plot / points.length;
        points.forEach((point, index) => {
            const tall = Math.max(point.value > 0 ? 1.5 : 0, (point.value / max) * height);
            if (tall) rect(MARGIN + axis + index * slot + slot * 0.18, base, Math.min(slot * 0.64, 28), tall, index === points.length - 1 ? BRASS : GREEN);
        });
        const every = Math.ceil(points.length / (landscape ? 10 : 6));
        points.forEach((point, index) => {
            if (index % every === 0) text(point.label, MARGIN + axis + index * slot + slot * 0.18, base - 12, { size: 6.5, ink: MUTED });
        });
        y = base - 34;
    };

    const share = ({ items }) => {
        if (!items.length) { room(30); text('No records for this period.', MARGIN, y - 4, { ink: MUTED }); y -= 30; return; }
        const label = CONTENT * 0.32;
        const track = CONTENT * 0.36;
        items.forEach((item, index) => {
            room(20);
            const pct = Math.max(0, Math.min(100, Number(item.pct) || 0));
            text(wrap(item.label, label - 10, 8.5)[0], MARGIN, y - 3, { size: 8.5 });
            rect(MARGIN + label, y - 3, track, 6, TINT);
            if (pct) rect(MARGIN + label, y - 3, Math.max(1.5, (track * pct) / 100), 6, item.tone === 'danger' ? DANGER : SERIES[index % SERIES.length]);
            text(`${pct}%`, MARGIN + label + track + 34, y - 3, { size: 8, ink: MUTED, align: 'right' });
            text(item.value, W - MARGIN, y - 3, { size: 8.5, font: bold, align: 'right' });
            y -= 19;
        });
        y -= 16;
    };

    const notes = ({ items }) => {
        items.forEach((item) => {
            const lines = wrap(item, CONTENT - 16, 9);
            room(lines.length * 13 + 4);
            rect(MARGIN, y - 1, 4, 4, BRASS);
            lines.forEach((value, i) => text(value, MARGIN + 14, y - 3 - i * 13, { size: 9 }));
            y -= lines.length * 13 + 5;
        });
        y -= 14;
    };

    const callout = ({ text: message, tone }) => {
        const lines = wrap(message, CONTENT - 26, 9, bold);
        const height = lines.length * 13 + 14;
        room(height + 8);
        rect(MARGIN, y - height, CONTENT, height, tone === 'danger' ? [252, 241, 241] : TINT);
        rect(MARGIN, y - height, 3, height, tone === 'danger' ? DANGER : GREEN);
        lines.forEach((value, i) => text(value, MARGIN + 14, y - 16 - i * 13, { size: 9, font: bold, ink: tone === 'danger' ? DANGER : INK }));
        y -= height + 16;
    };

    const blocks = { kpis: (s) => kpis(s.items), table, bars, share, notes, callout };
    for (const section of sections) {
        if (section.newPage && y < H - 90) addPage();
        heading(section.heading, section.type === 'bars' ? 160 : 60);
        blocks[section.type](section);
    }

    const pages = doc.getPages();
    pages.forEach((current, index) => {
        if (cover && index === 0) return;
        page = current;
        rule(MARGIN, 38, W - MARGIN);
        text('CONFIDENTIAL', MARGIN, 24, { size: 6.5, font: bold, ink: GREEN, tracking: 1.4 });
        text(`Beverly  ·  Generated ${stamp}`, MARGIN + 92, 24, { size: 7, ink: MUTED });
        text(`Page ${cover ? index : index + 1} of ${cover ? pages.length - 1 : pages.length}`, W - MARGIN, 24, { size: 7, ink: MUTED, align: 'right' });
    });
    return doc.save();
}
