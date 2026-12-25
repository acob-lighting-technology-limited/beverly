/**
 * The Beverly report system. Every branded PDF (browser and server) is described as data and laid out here, so all
 * reports share one design. Coordinates in this file run from the top-left corner of the page.
 *
 * Callers pass the brand fonts and logos as bytes (see pdf-report-browser.js and pdf-report-node.js).
 */

// The PUE app's "White and green" palette. Green is the only accent; amber and red mean status and nothing else.
const INK = '#0f1a12';
const SOFT = '#546258';
const FAINT = '#7c8a80';
const WHITE = '#ffffff';
const HAIR = '#e1e9e3';
const NIGHT = '#0e2b10';
const DEEP = '#0d6e22';
const GREEN = '#138a2f';
const LEAF = '#35b553';
const MINT = '#7dfc9a';
const PALE = '#b9d3c0';
const MIST = '#eef6f0';
const DANGER = '#b4332e';
const AMBER = '#8a5a06';
const SERIES = [GREEN, NIGHT, LEAF, '#8fcb9d', '#7c8a80', '#c5ddcb'];
const RADIUS = 4;
const WAITING = /review|pending|hold|processing|queued/i;

const A4 = [595.28, 841.89];
const M = 48;
const BOTTOM = 62;

const STATUS = [
    [/^(delivered|successful|success|approved|settled|active|completed|paid|resolved|sent)$/i, GREEN, MIST],
    [/(review|pending|processing|queued|hold|awaiting|open)/i, AMBER, '#fbefd8'],
    [/(failed|rejected|declined|cancelled|suspended|error|mismatch|blocked)/i, DANGER, '#f9e5e3'],
];

const NUMERIC = /^[-+]?\(?(₦|NGN\s?)?[-+]?[\d,]+(\.\d+)?\)?\s?(%|kWh)?$/i;
const IDENTIFIER = /^(\d{7,}|\+\d{9,}|[A-Z]{2,5}[-_][A-Z0-9-_]{4,}|[0-9a-f]{8}-[0-9a-f-]{20,})$/i;
const amountOf = (value) => Number(String(value ?? '').replace(/[^0-9.-]/g, '')) || 0;
const filled = (rows, i) => rows.map((row) => String(row[i] ?? '').trim()).filter((v) => v && v !== '—' && v !== '-');

const SECTION_TYPES = ['kpis', 'table', 'bars', 'share', 'ranking', 'notes', 'callout'];

/** Fail loudly on a malformed report rather than print a page that quietly misleads. */
export function validateReport({ title, sections }) {
    if (!String(title ?? '').trim()) throw new Error('A report needs a title.');
    if (!Array.isArray(sections)) throw new Error('A report needs a list of sections.');
    sections.forEach((section, index) => {
        const where = `Report section ${index + 1} (${section?.type})`;
        if (!SECTION_TYPES.includes(section?.type)) throw new Error(`${where}: unknown type.`);
        if (section.type === 'table') {
            if (!section.columns?.length) throw new Error(`${where}: a table needs columns.`);
            const wrong = [...section.rows, ...(section.totals ? [section.totals] : [])].find((row) => row.length !== section.columns.length);
            if (wrong) throw new Error(`${where}: a row has ${wrong.length} cells for ${section.columns.length} columns.`);
        }
        if (section.type === 'bars' && section.points.some((p) => !Number.isFinite(p.value))) throw new Error(`${where}: a value is not a number.`);
    });
}

/** A short fingerprint of the figures, so two copies of a report can be checked against each other. */
async function fingerprint(options) {
    const data = new TextEncoder().encode(JSON.stringify([options.title, options.period, options.sections], (_, v) => (typeof v === 'function' ? undefined : v)));
    const hash = await globalThis.crypto.subtle.digest('SHA-256', data);
    const hex = [...new Uint8Array(hash)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    return `BV-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8)}`;
}

export async function buildReportPdf(options) {
    validateReport(options);
    const lib = await import('pdf-lib');
    const fontkit = (await import('@pdf-lib/fontkit')).default;
    const {
        title, kicker = 'Report', subtitle = '', period = '', preparedBy = '', cover = false, headline = null,
        sections, fonts, logo = null, coverLogo = null, ribbon = null, generatedAt = new Date(),
    } = options;
    if (!fonts) throw new Error('A report needs the brand fonts.');

    const widest = Math.max(0, ...sections.map((s) => (s.type === 'table' ? s.columns.length : 0)));
    const landscape = options.orientation ? options.orientation === 'landscape' : widest > 7;
    const [W, H] = landscape ? [A4[1], A4[0]] : A4;
    const CW = W - M * 2;
    const reference = await fingerprint(options);

    const doc = await lib.PDFDocument.create();
    doc.registerFontkit(fontkit);
    doc.setTitle(String(title));
    doc.setAuthor('Beverly');
    doc.setCreator('Beverly report system');
    doc.setSubject(`${kicker} · ${reference}`);

    // Only the letters a report uses are embedded. This relies on the fonts having no substitution tables (fonts/README.md).
    const face = async (bytes) => doc.embedFont(bytes, { subset: true });
    const F = {
        text: await face(fonts.regular),
        medium: await face(fonts.medium),
        semi: await face(fonts.semibold),
        bold: await face(fonts.bold),
        head: await face(fonts.heading),
        display: await face(fonts.display),
        mono: await face(fonts.mono),
    };
    const charset = new Map(Object.values(F).map((font) => [font, new Set(font.getCharacterSet())]));
    const image = async (bytes) => {
        if (!bytes) return null;
        try { return await doc.embedPng(bytes); } catch { return null; }
    };
    const logoImage = await image(logo);
    const coverImage = await image(coverLogo);
    const stamp = `${generatedAt.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} WAT`;

    const color = (hex) => lib.rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255));
    let page;
    let y = 0;
    let running = '';

    /* ---------------------------------------------------------------- primitives */
    const clean = (value) => [...String(value ?? '').replace(/[\r\n\t]+/g, ' ').normalize('NFC')]
        .map((ch) => {
            const code = ch.codePointAt(0);
            if (charset.get(F.text).has(code)) return code === 0x2013 || code === 0x2014 ? '-' : ch;
            const base = ch.normalize('NFKD').replace(/\p{M}/gu, '');
            return base && [...base].every((b) => charset.get(F.text).has(b.codePointAt(0))) ? base : '?';
        }).join('');
    /** Split into runs, borrowing Inter for anything a display face lacks. */
    const runs = (value, font) => {
        const out = [];
        for (const ch of value) {
            const use = charset.get(font).has(ch.codePointAt(0)) ? font : F.semi;
            if (out.length && out[out.length - 1][1] === use) out[out.length - 1][0] += ch;
            else out.push([ch, use]);
        }
        return out;
    };
    // Shaping text is the slow part of a long report, so each distinct string is shaped once, at size 1.
    const units = new Map(Object.values(F).map((font) => [font, new Map()]));
    const widthOf = (part, font) => {
        const known = units.get(font);
        if (!known.has(part)) known.set(part, font.widthOfTextAtSize(part, 1));
        return known.get(part);
    };
    const measure = (value, size, font = F.text, track = 0) => {
        const s = clean(value);
        return runs(s, font).reduce((sum, [part, use]) => sum + widthOf(part, use) * size, 0) + track * [...s].length;
    };
    const text = (value, x, top, { size = 9, font = F.text, ink = INK, align = 'left', track = 0, opacity = 1 } = {}) => {
        const s = clean(value);
        if (!s) return;
        const width = measure(s, size, font, track);
        let cursor = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
        if (track) page.pushOperators(lib.setCharacterSpacing(track));
        for (const [part, use] of runs(s, font)) {
            const marked = /\p{M}/u.test(part);
            const plain = marked ? part.replace(/\p{M}/gu, '') : part;
            page.drawText(plain, { x: cursor, y: H - top, size, font: use, color: color(ink), opacity });
            if (marked) placeMarks(part, cursor, top, size, use, ink, track);
            cursor += widthOf(plain, use) * size + track * [...plain].length;
        }
        if (track) page.pushOperators(lib.setCharacterSpacing(0));
    };
    const placeMarks = (part, x, top, size, font, ink, track) => {
        const face = font.embedder.font;
        let before = '';
        let base = '';
        for (const ch of part) {
            if (!/\p{M}/u.test(ch)) { before += base; base = ch; continue; }
            const { bbox } = face.glyphForCodePoint(ch.codePointAt(0));
            const centre = widthOf(before, font) * size + track * [...before].length + (widthOf(base, font) * size) / 2;
            const lift = base !== base.toLowerCase() && bbox.minY > 0 ? size * 0.2 : 0;
            page.drawText(ch, { x: x + centre - ((bbox.minX + bbox.maxX) / 2 / face.unitsPerEm) * size, y: H - top + lift, size, font, color: color(ink) });
        }
    };
    const rect = (x, top, w, h, fill, radius = 0, opacity = 1) => {
        if (w <= 0 || h <= 0) return;
        const r = Math.min(radius, w / 2, h / 2);
        if (!r) { page.drawRectangle({ x, y: H - top - h, width: w, height: h, color: color(fill), opacity }); return; }
        page.drawSvgPath(`M ${x + r} ${top} h ${w - 2 * r} q ${r} 0 ${r} ${r} v ${h - 2 * r} q 0 ${r} ${-r} ${r} h ${-(w - 2 * r)} q ${-r} 0 ${-r} ${-r} v ${-(h - 2 * r)} q 0 ${-r} ${r} ${-r} Z`, { x: 0, y: H, color: color(fill), opacity, borderWidth: 0 });
    };
    const line = (x1, t1, x2, t2, ink = HAIR, thickness = 0.6, opacity = 1, dash) => page.drawLine({ start: { x: x1, y: H - t1 }, end: { x: x2, y: H - t2 }, thickness, color: color(ink), opacity, dashArray: dash });
    const path = (d, { fill, stroke, width = 1, opacity = 1 } = {}) => page.drawSvgPath(d, {
        x: 0, y: H, borderWidth: stroke ? width : 0, ...(fill ? { color: color(fill), opacity } : {}), ...(stroke ? { borderColor: color(stroke), borderOpacity: opacity } : {}),
    });
    const dot = (x, top, r, fill, opacity = 1) => page.drawCircle({ x, y: H - top, size: r, color: color(fill), opacity });

    /** An invisible clickable area that jumps to a spot on another page. */
    const jump = (from, x, top, w, h, to, at = 0) => from.node.addAnnot(doc.context.register(doc.context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [x, H - top - h, x + w, H - top], Border: [0, 0, 0],
        Dest: [to.ref, 'XYZ', null, H - at, null],
    })));
    const bookmark = (entries) => {
        if (!entries.length) return;
        const root = doc.context.nextRef();
        const refs = entries.map(() => doc.context.nextRef());
        entries.forEach((entry, i) => doc.context.assign(refs[i], doc.context.obj({
            Title: lib.PDFHexString.fromText(entry.label), Parent: root, Dest: [entry.target.ref, 'XYZ', null, H - entry.at, null],
            ...(i ? { Prev: refs[i - 1] } : {}), ...(i < refs.length - 1 ? { Next: refs[i + 1] } : {}),
        })));
        doc.context.assign(root, doc.context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1), Count: refs.length }));
        doc.catalog.set(lib.PDFName.of('Outlines'), root);
    };

    /** Word wrap; words wider than the column are broken so nothing is ever cut off. */
    const wrap = (value, width, size, font = F.text) => {
        const lines = [];
        let current = '';
        for (const word of clean(value).split(' ').filter(Boolean)) {
            const next = current ? `${current} ${word}` : word;
            if (measure(next, size, font) <= width) { current = next; continue; }
            if (current) lines.push(current);
            current = '';
            for (const ch of word) {
                if (current && measure(current + ch, size, font) > width) { lines.push(current); current = ''; }
                current += ch;
            }
        }
        if (current) lines.push(current);
        return lines.length ? lines : [''];
    };
    const ellipsis = (value, width, size, font) => {
        let s = clean(value);
        if (measure(s, size, font) <= width) return s;
        while (s && measure(`${s}…`, size, font) > width) s = s.slice(0, -1);
        return `${s}…`;
    };
    const fit = (value, width, max, min, font) => {
        let size = max;
        while (size > min && measure(value, size, font) > width) size -= 0.5;
        return size;
    };
    const seasonRibbon = (top) => {
        if (!ribbon?.length) return;
        let x = 0;
        for (let i = 0; x < W; i = (i + 1) % ribbon.length) {
            rect(x, top, Math.min(ribbon[i].weight, W - x), 3, ribbon[i].color);
            x += ribbon[i].weight;
        }
    };
    const brand = (img, x, top, height, ink) => {
        if (!img) { text('BEVERLY', x, top + height * 0.75, { size: height * 0.62, font: F.display, ink, track: 1.5 }); return; }
        const width = (img.width / img.height) * height;
        page.drawImage(img, { x, y: H - top - height, width, height });
    };

    /* ---------------------------------------------------------------- pages */
    const blankPage = () => {
        page = doc.addPage([W, H]);
        rect(0, 0, W, H, WHITE);
    };
    const addPage = () => {
        blankPage();
        rect(M, 0, 64, 4, GREEN);
        seasonRibbon(4);
        brand(logoImage, M, 24, 20, NIGHT);
        text(ellipsis(title, CW * 0.6, 8, F.semi), W - M, 33, { size: 8, font: F.semi, align: 'right' });
        text(running || period || kicker, W - M, 45, { size: 7.5, ink: FAINT, align: 'right' });
        line(M, 58, W - M, 58);
        y = 84;
    };
    const room = (height) => {
        if (y + height <= H - BOTTOM) return false;
        addPage();
        return true;
    };

    /* ---------------------------------------------------------------- the cell */
    // Beverly's signature: one square is one unit of the report's own data, a day of energy or a meter.
    const square = (x, top, side, fill, opacity = 1) => rect(x, top, side, side, fill, Math.min(RADIUS / 2, side / 4), opacity);

    /** Columns of cells, one column per value, lit from the floor up. */
    const skyline = (values, x, top, w, h, { lit = LEAF, peak = MINT, unlit = WHITE, faint = 0.07 } = {}) => {
        const shown = values.length > 45 ? values.slice(-45) : values;
        const max = Math.max(...shown, 1);
        const pitch = Math.min(w / shown.length, h / 4);
        const side = pitch * 0.74;
        const rows = Math.max(4, Math.floor(h / pitch));
        const step = w / shown.length;
        shown.forEach((value, column) => {
            const on = value > 0 ? Math.max(1, Math.round((value / max) * rows)) : 0;
            for (let row = 0; row < rows; row += 1) {
                const at = top + h - (row + 1) * pitch;
                if (row < on) square(x + column * step + (step - side) / 2, at, side, value === max ? peak : lit, value === max ? 1 : 0.45 + (0.55 * (row + 1)) / on);
                else square(x + column * step + (step - side) / 2, at, side, unlit, faint);
            }
        });
    };

    /** How many cells each part of a split gets: real counts when they are small enough, otherwise per cent. */
    const cellsFor = (items) => {
        const counts = items.map((item) => Number(item.count));
        const real = counts.every(Number.isInteger) && counts.reduce((a, b) => a + b, 0) > 0 && counts.reduce((a, b) => a + b, 0) <= 1500;
        if (real) return { counts, real };
        const total = items.reduce((sum, item) => sum + (Number(item.pct) || 0), 0) || 1;
        const exact = items.map((item) => ((Number(item.pct) || 0) / total) * 100);
        const whole = exact.map(Math.floor);
        exact.map((v, i) => [v - whole[i], i]).sort((a, b) => b[0] - a[0]).slice(0, 100 - whole.reduce((a, b) => a + b, 0)).forEach(([, i]) => { whole[i] += 1; });
        return { counts: whole, real };
    };
    const squareMeans = ({ items, unit = 'item' }) => (cellsFor(items).real ? `Each square is one ${unit}` : 'Each square is 1%');
    const toneOf = (item, i, palette, danger, waiting) => (item.tone === 'danger' ? danger : /hold/i.test(item.label) ? '#f0d38f' : WAITING.test(item.label) ? waiting : palette[i % palette.length]);

    /** A field of cells, coloured by part. Returns the height used. */
    const field = (items, tones, x, top, w, maxH, maxSide = 18) => {
        const { counts } = cellsFor(items);
        const total = counts.reduce((a, b) => a + b, 0);
        let pitch = Math.min(maxSide, Math.sqrt((w * maxH) / total));
        while (pitch > 2 && Math.ceil(total / Math.floor(w / pitch)) * pitch > maxH) pitch -= 0.25;
        const columns = Math.floor(w / pitch);
        let n = 0;
        counts.forEach((count, i) => {
            for (let k = 0; k < count; k += 1, n += 1) square(x + (n % columns) * pitch, top + Math.floor(n / columns) * pitch, pitch * 0.78, tones[i]);
        });
        return Math.ceil(total / columns) * pitch;
    };

    /* ---------------------------------------------------------------- cover */
    const coverData = () => {
        const series = sections.find((s) => s.type === 'bars' && s.points.filter((p) => p.value).length > 1);
        if (series) return { values: series.points.map((p) => p.value), caption: `${series.heading ?? 'Activity'}, ${series.points[0].label} to ${series.points.at(-1).label}. Taller means more.` };
        const trend = sections.find((s) => s.type === 'kpis' && s.trend?.length > 1);
        if (trend) return { values: trend.trend, caption: 'How it moved over these dates. Taller means more.' };
        const split = sections.find((s) => s.type === 'share' && s.items.length);
        if (!split) return null;
        return { split: split.items, caption: `${squareMeans(split)}.` };
    };
    const COVER_TONES = [LEAF, MINT, PALE, '#5c8f68'];
    const drawCover = () => {
        page = doc.addPage([W, H]);
        rect(0, 0, W, H, NIGHT);
        seasonRibbon(0);
        brand(coverImage ?? logoImage, M, 46, 34, WHITE);
        text(reference, W - M, 66, { size: 8, font: F.mono, ink: PALE, align: 'right' });

        const top = H * (landscape ? 0.21 : 0.165);
        text(kicker, M, top, { size: 11.5, font: F.semi, ink: MINT });
        let size = landscape ? 42 : 54;
        let lines = wrap(title, CW * 0.94, size, F.display);
        while (size > 26 && lines.length > 2) { size -= 3; lines = wrap(title, CW * 0.94, size, F.display); }
        let at = top + size + 12;
        for (const value of lines) { text(value, M - 2, at, { size, font: F.display, ink: WHITE, track: -1.4 }); at += size * 1.04; }
        if (subtitle) for (const value of wrap(subtitle, CW * 0.7, 12.5)) { text(value, M, at - 6, { size: 12.5, ink: PALE }); at += 18; }

        if (headline) {
            const from = at + (landscape ? 8 : 34);
            line(M, from - 14, M + 40, from - 14, LEAF, 2);
            text(String(headline.label), M, from + 6, { size: 10.5, font: F.medium, ink: PALE });
            const big = fit(headline.value, CW, landscape ? 46 : 66, 20, F.display);
            text(headline.value, M - 2, from + big + 10, { size: big, font: F.display, ink: MINT, track: -1.8 });
            if (headline.note) text(headline.note, M, from + big + 30, { size: 9.5, ink: PALE });
            at = from + big + 30;
        }

        const base = H - 98;
        const picture = coverData();
        const from = Math.max(at + 30, H * (landscape ? 0.6 : 0.56));
        const room_ = base - 34 - from;
        if (picture && room_ > 40) {
            if (picture.values) skyline(picture.values, M, from, CW, room_);
            else {
                const tones = picture.split.map((item, i) => toneOf(item, i, COVER_TONES, '#e5857f', '#e6b04a'));
                const used = field(picture.split, tones, M, from, CW, room_ - 24, 30);
                let x = M;
                picture.split.slice(0, 4).forEach((item, i) => {
                    square(x, from + used + 9, 8, tones[i]);
                    const label = `${item.label}, ${item.pct}%`;
                    text(label, x + 13, from + used + 16, { size: 8.6, ink: WHITE });
                    x += measure(label, 8.6) + 34;
                });
            }
            text(picture.caption, M, base - 14, { size: 7.8, ink: PALE });
        }

        const facts = [['Dates covered', period || 'Up to the day it was made'], ['Made by', preparedBy || 'Beverly'], ['Made on', stamp], ['Privacy', 'Confidential']];
        const widths = [0.31, 0.3, 0.25, 0.14].map((part) => part * CW);
        line(M, base, W - M, base, WHITE, 0.6, 0.22);
        let x = M;
        facts.forEach(([label, value], i) => {
            text(label, x, base + 22, { size: 7.6, ink: PALE });
            wrap(value, widths[i] - 12, 8.5, F.medium).slice(0, 3).forEach((part, row) => text(part, x, base + 38 + row * 12, { size: 8.5, font: F.medium, ink: WHITE }));
            x += widths[i];
        });
    };

    /* ---------------------------------------------------------------- back cover */
    const drawBack = () => {
        page = doc.addPage([W, H]);
        rect(0, 0, W, H, NIGHT);
        const mark = H * 0.3;
        brand(coverImage ?? logoImage, M, mark, 46, WHITE);
        text('End of report', M, mark + 108, { size: 11.5, font: F.semi, ink: MINT });
        text(reference, M - 1, mark + 148, { size: 30, font: F.mono, ink: WHITE, track: -0.5 });
        wrap('This code is made from the numbers in this report. Copies with the same numbers have the same code. If a number changes, the code changes too.', Math.min(CW, 360), 10.5)
            .forEach((value, i) => text(value, M, mark + 178 + i * 16, { size: 10.5, ink: PALE }));
        const picture = coverData();
        if (picture?.values) skyline(picture.values, M, H - 180, CW * 0.45, 70, { faint: 0.05 });
        line(M, H - 84, W - M, H - 84, WHITE, 0.6, 0.22);
        text(title, M, H - 60, { size: 8.5, font: F.medium, ink: WHITE });
        text(`Confidential. Made on ${stamp}`, M, H - 46, { size: 8, ink: PALE });
        text('beverly.acoblighting.com', W - M, H - 46, { size: 8, ink: PALE, align: 'right' });
    };

    /* ---------------------------------------------------------------- blocks */
    const contents = [];
    const ABOUT = {
        kpis: 'The key numbers at a glance.', bars: 'How it changed over these dates.', share: 'How the total splits up.',
        ranking: 'Who came out on top.', table: 'The full list, line by line.', notes: 'Short points worth knowing.', callout: 'Something to read first.',
    };
    const figureOf = (section) => {
        if (section.type === 'kpis') return section.items[0]?.value;
        if (section.type === 'bars') return (section.format ?? ((v) => v.toLocaleString('en-NG')))(section.points.reduce((a, p) => a + p.value, 0));
        if (section.type === 'share') { const lead = [...section.items].sort((a, b) => b.pct - a.pct)[0]; return lead && `${lead.pct}% ${lead.label.toLowerCase()}`; }
        if (section.type === 'ranking') return [...section.items].sort((a, b) => b.amount - a.amount)[0]?.value;
        if (section.type === 'table') return `${section.rows.length} ${section.rows.length === 1 ? 'line' : 'lines'}`;
        return `${section.items?.length ?? 0} ${section.items?.length === 1 ? 'point' : 'points'}`;
    };
    const heading = (section, needed) => {
        if (!section.heading) return;
        running = section.heading;
        room(needed + 62);
        contents.push({ label: section.heading, note: section.summary ?? ABOUT[section.type], figure: figureOf(section), page: doc.getPageCount(), target: page, at: Math.max(0, y - 16) });
        text(section.heading, M - 1, y + 22, { size: 22, font: F.display, track: -0.7 });
        y += 32;
        if (section.summary) for (const value of wrap(section.summary, CW * 0.8, 9.6)) { text(value, M, y + 8, { size: 9.6, ink: SOFT }); y += 14; }
        y += 18;
    };

    const kpis = ({ items, trend, lede }) => {
        if (!items.length) return;
        if (lede) {
            const lines = wrap(lede, CW * 0.92, 19, F.head);
            room(lines.length * 25 + 200);
            lines.forEach((value, i) => text(value, M, y + 16 + i * 25, { size: 19, font: F.head, ink: DEEP, track: -0.5 }));
            y += lines.length * 25 + 18;
        }
        const [first, ...others] = items;
        const side = others.slice(0, 2);
        const rest = others.slice(2);
        const tall = 174;
        const gap = 8;
        const wide = side.length ? CW * 0.62 : CW;
        room(tall + (rest.length ? 72 : 0));
        rect(M, y, wide, tall, NIGHT);
        text(String(first.label), M + 20, y + 28, { size: 10, font: F.medium, ink: PALE });
        const big = fit(first.value, wide - 40, 42, 18, F.display);
        text(first.value, M + 19, y + 72, { size: big, font: F.display, ink: WHITE, track: -1.2 });
        if (first.note) text(ellipsis(first.note, wide - 40, 8.8, F.text), M + 20, y + 91, { size: 8.8, ink: PALE });
        if (trend?.length > 1) skyline(trend, M + 18, y + 104, wide - 36, 54, { faint: 0.06 });
        const each = side.length === 2 ? (tall - gap) / 2 : tall;
        side.forEach((item, i) => {
            const x = M + wide + gap;
            const w = CW - wide - gap;
            const top = y + i * (each + gap);
            rect(x, top, w, each, MIST);
            text(String(item.label), x + 14, top + 22, { size: 8.8, ink: SOFT });
            const size = fit(item.value, w - 28, 24, 11, F.display);
            text(item.value, x + 13, top + 52, { size, font: F.display, ink: item.tone === 'danger' ? DANGER : INK, track: -0.6 });
            if (item.note) text(ellipsis(item.note, w - 28, 7.8, F.text), x + 14, top + 69, { size: 7.8, ink: SOFT });
        });
        y += tall + 20;

        const perRow = Math.min(rest.length, landscape ? 5 : 4) || 1;
        const width = CW / perRow;
        for (let start = 0; start < rest.length; start += perRow) {
            room(64);
            rest.slice(start, start + perRow).forEach((item, column) => {
                const x = M + column * width;
                line(x, y, x + width - 14, y, INK, 1.2);
                text(String(item.label), x, y + 16, { size: 8.4, ink: SOFT });
                const size = fit(item.value, width - 16, 17, 9, F.head);
                text(item.value, x, y + 39, { size, font: F.head, ink: item.tone === 'danger' ? DANGER : INK });
                if (item.note) text(ellipsis(item.note, width - 16, 7.6, F.text), x, y + 53, { size: 7.6, ink: SOFT });
            });
            y += 68;
        }
        y += 18;
    };

    const bars = ({ points, format = (v) => v.toLocaleString('en-NG') }) => {
        if (!points.some((p) => p.value)) return emptyState('Nothing happened in these dates.');
        const height = 172;
        room(height + 112);
        const values = points.map((p) => p.value);
        const total = values.reduce((a, b) => a + b, 0);
        const peak = values.indexOf(Math.max(...values));
        const mean = total / values.length;
        text(format(total), M - 1, y + 24, { size: 26, font: F.display, ink: DEEP, track: -0.8 });
        text('Total for these dates', M, y + 40, { size: 8.4, ink: SOFT });
        text(format(Math.round(mean)), W - M, y + 24, { size: 14, font: F.head, align: 'right' });
        text('Average (dashed line)', W - M, y + 40, { size: 8.4, ink: SOFT, align: 'right' });
        y += 74;
        const rough = (values[peak] * 1.05) / 4 || 1;
        const unit = 10 ** Math.floor(Math.log10(rough));
        const max = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * unit >= rough) * unit * 4;
        const axis = 58;
        const left = M + axis;
        const plot = CW - axis;
        const base = y + height;
        const at = (v) => base - (v / max) * height;
        for (const step of [0, 0.25, 0.5, 0.75, 1]) {
            line(left, base - height * step, W - M, base - height * step, HAIR, 0.6);
            text(format(Math.round(max * step)), left - 9, base - height * step + 2.5, { size: 6.8, ink: FAINT, align: 'right' });
        }
        const slot = plot / points.length;
        const xs = points.map((_, i) => left + slot * (i + 0.5));
        const w = Math.min(slot * 0.7, 34);
        points.forEach((p, i) => rect(xs[i] - w / 2, at(p.value), w, base - at(p.value), i === peak ? DEEP : '#a9d8b6', 2));
        line(left, at(mean), W - M, at(mean), INK, 0.7, 0.55, [3, 3]);
        const flag = `${format(values[peak])} on ${points[peak].label}`;
        const wide = measure(flag, 8, F.semi) + 16;
        const fx = Math.min(Math.max(xs[peak] - wide / 2, left), W - M - wide);
        rect(fx, at(values[peak]) - 24, wide, 17, NIGHT);
        text(flag, fx + 8, at(values[peak]) - 12.5, { size: 8, font: F.semi, ink: WHITE });
        line(xs[peak], at(values[peak]) - 7, xs[peak], at(values[peak]), NIGHT, 1);
        const every = Math.ceil(points.length / (landscape ? 12 : 7));
        points.forEach((p, i) => { if (i % every === 0) text(p.label, xs[i], base + 14, { size: 6.8, ink: FAINT, align: 'center' }); });
        y = base + 40;
    };

    const emptyState = (message) => {
        room(52);
        rect(M, y, CW, 40, MIST);
        text(message, W / 2, y + 24, { size: 9, ink: SOFT, align: 'center' });
        y += 58;
    };

    /** A field of cells with its figures beside it. */
    const share = ({ items, unit }) => {
        if (!items.length) return emptyState('Nothing to show for these dates.');
        const side = 168;
        const row = 44;
        const rows = items.length * row;
        const height = Math.max(side * 0.72, rows);
        room(height + 24);
        const tones = items.map((item, i) => toneOf(item, i, SERIES, DANGER, '#d99a1f'));
        const used = field(items, tones, M, y, side, height);
        const left = M + side + 28;
        items.forEach((item, i) => {
            const top = y + i * row;
            line(left, top, W - M, top, i ? HAIR : INK, i ? 0.6 : 1.2);
            square(left, top + 15, 10, tones[i]);
            text(ellipsis(item.label, (W - M - left) * 0.42, 10, F.semi), left + 18, top + 23, { size: 10, font: F.semi });
            text(item.value, left + 18, top + 35, { size: 8.4, ink: SOFT });
            text(`${item.pct}%`, W - M, top + 30, { size: 22, font: F.display, ink: item.tone === 'danger' ? DANGER : INK, align: 'right', track: -0.6 });
        });
        text(squareMeans({ items, unit }), M, y + used + 12, { size: 7.6, ink: FAINT });
        y += Math.max(used + 14, rows) + 34;
    };

    /** Leaderboard: the largest first, each with a bar to scale. */
    const ranking = ({ items, limit = 10 }) => {
        if (!items.length) return emptyState('Nothing to show for these dates.');
        const top = [...items].sort((a, b) => b.amount - a.amount).slice(0, limit);
        const max = Math.max(...top.map((item) => item.amount), 1);
        const [first, ...rest] = top;
        room(66 + Math.min(rest.length, 3) * 27);
        rect(M, y, CW, 60, NIGHT);
        const value = measure(first.value, 21, F.display);
        text('1', M + 18, y + 37, { size: 20, font: F.display, ink: MINT });
        const named = fit(first.label, CW - value - 86, 11.5, 8.5, F.head);
        text(ellipsis(first.label, CW - value - 86, named, F.head), M + 44, y + 27, { size: named, font: F.head, ink: WHITE });
        if (first.note) text(first.note, M + 44, y + 43, { size: 8.4, ink: PALE });
        text(first.value, W - M - 18, y + 38, { size: 21, font: F.display, ink: MINT, align: 'right', track: -0.5 });
        y += 66;
        const meter = 60;
        const room_ = CW - meter - 44 - 112;
        rest.forEach((item, i) => {
            room(27);
            text(String(i + 2), M + 18, y + 17, { size: 9, font: F.head, ink: i < 2 ? DEEP : FAINT });
            const name = ellipsis(item.label, room_ - (item.note ? measure(item.note, 7.6) + 12 : 0), 9, F.medium);
            text(name, M + 44, y + 17, { size: 9, font: F.medium });
            if (item.note) text(item.note, M + 52 + measure(name, 9, F.medium), y + 17, { size: 7.6, ink: FAINT });
            rect(W - M - 88 - meter, y + 11, (meter * item.amount) / max, 6, LEAF, 2);
            text(item.value, W - M - 4, y + 17, { size: 9.2, font: F.semi, align: 'right' });
            y += 27;
            if (i < rest.length - 1) line(M + 44, y, W - M, y);
        });
        y += 30;
    };

    const table = (section) => {
        const { columns, rows, totals, groupBy, empty = 'Nothing to show for these dates.' } = section;
        if (!rows.length) return emptyState(empty);
        const n = columns.length;
        const size = n > 9 ? 6.8 : n > 6 ? 7.8 : 8.6;
        const pad = n > 9 ? 4 : 7;
        const cells = rows.map((row) => columns.map((_, i) => String(row[i] ?? '')));
        const kind = columns.map((column, i) => {
            const values = filled(cells, i);
            if (/status|state|outcome/i.test(column.header) && values.length && values.every((v) => v.length < 24)) return 'status';
            if (values.length && values.every((v) => IDENTIFIER.test(v))) return 'code';
            if (values.length && values.every((v) => NUMERIC.test(v) && !/^\d{7,}$/.test(v))) return 'number';
            return 'text';
        });
        const right = columns.map((column, i) => (column.align ? column.align === 'right' : kind[i] === 'number'));
        const fontFor = (i) => (kind[i] === 'code' ? F.mono : F.text);
        const sizeFor = (i) => (kind[i] === 'code' ? size - 0.6 : size);
        // A money column that varies gets a quiet bar behind each figure.
        const bar = columns.map((column, i) => (column.bar ? Math.max(...cells.map((row) => amountOf(row[i])), 0) : 0));
        const natural = columns.map((column, i) => Math.min(200, Math.max(
            measure(column.header, size - 0.6, F.semi),
            ...cells.slice(0, 200).map((row) => measure(row[i], sizeFor(i), fontFor(i)) + (kind[i] === 'status' ? 14 : 0)),
            totals ? measure(totals[i] ?? '', size, F.bold) : 0,
        ) + pad * 2 + 2));
        const sum = natural.reduce((a, b) => a + b, 0);
        let widths;
        if (sum <= CW) widths = natural.map((w) => w * (CW / sum));
        else {
            const fair = CW / n;
            const fixed = natural.filter((w) => w <= fair).reduce((a, b) => a + b, 0);
            const flexible = sum - fixed;
            widths = natural.map((w) => (w <= fair ? w : w * ((CW - fixed) / flexible)));
        }
        const lefts = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0));
        const anchor = (i) => (right[i] ? lefts[i] + widths[i] - pad : lefts[i] + pad);
        const leading = size + 3.6;
        const header = () => {
            const lines = columns.map((column, i) => wrap(column.header, widths[i] - pad * 2, size - 0.6, F.semi));
            const height = Math.max(...lines.map((l) => l.length)) * (size + 1) + 14;
            rect(M, y, CW, height, NIGHT);
            lines.forEach((l, i) => l.forEach((value, j) => text(value, anchor(i), y + 8 + size + j * (size + 1), { size: size - 0.6, font: F.semi, ink: WHITE, align: right[i] ? 'right' : 'left' })));
            y += height;
        };
        const groupBand = (label) => {
            const members = cells.filter((row) => row[groupBy] === label).length;
            rect(M, y + 3, CW, 19, MIST);
            text(label || 'Not recorded', M + pad, y + 16, { size: 8.4, font: F.head, ink: DEEP });
            text(`${members} listed`, W - M - pad, y + 15.5, { size: 7.4, ink: SOFT, align: 'right' });
            y += 25;
        };
        room(84);
        header();
        let group;
        cells.forEach((row, index) => {
            const lines = row.map((value, i) => (kind[i] === 'status' ? [value] : wrap(value, widths[i] - pad * 2, sizeFor(i), fontFor(i)).slice(0, 12)));
            const height = Math.max(...lines.map((l) => l.length)) * leading + 10;
            const starts = groupBy !== undefined && row[groupBy] !== group;
            if (room(height + (starts ? 25 : 0))) header();
            if (starts) { group = row[groupBy]; groupBand(group); }
            lines.forEach((l, i) => {
                const tag = kind[i] === 'status' && row[i] ? STATUS.find(([pattern]) => pattern.test(row[i])) : null;
                if (tag) {
                    const label = ellipsis(row[i], widths[i] - pad * 2 - 12, size - 1, F.semi);
                    const w = measure(label, size - 1, F.semi) + 16;
                    const x = right[i] ? anchor(i) - w : anchor(i);
                    rect(x, y + 4, w, size + 5.5, tag[2]);
                    text(label, x + 8, y + 4 + size + 1, { size: size - 1, font: F.semi, ink: tag[1] });
                    return;
                }
                if (bar[i] && row[i]) {
                    const w = (widths[i] - pad * 2) * (amountOf(row[i]) / bar[i]);
                    rect(anchor(i) - (right[i] ? w : 0), y + size + 8.5, w, 1.6, LEAF);
                }
                l.forEach((value, j) => text(value, anchor(i), y + 6 + size + j * leading - 1, { size: sizeFor(i), font: fontFor(i), align: right[i] ? 'right' : 'left', ink: kind[i] === 'code' ? SOFT : INK }));
            });
            y += height;
            if (index < cells.length - 1) line(M, y, W - M, y, HAIR, 0.5);
        });
        line(M, y, W - M, y, INK, 0.8);
        if (totals) {
            if (room(leading + 18)) header();
            rect(M, y + 3, CW, leading + 13, NIGHT);
            totals.forEach((value, i) => text(String(value ?? ''), anchor(i), y + 9 + size + 3, { size, font: F.bold, ink: WHITE, align: right[i] ? 'right' : 'left' }));
            y += leading + 15;
        }
        y += 28;
    };

    const notes = ({ items }) => {
        const gap = 18;
        const perRow = landscape ? 3 : 2;
        const width = (CW - gap * (perRow - 1)) / perRow;
        for (let start = 0; start < items.length; start += perRow) {
            const row = items.slice(start, start + perRow);
            const span = row.length === 1 ? CW : width;
            const lines = row.map((item) => wrap(item, span - 4, 9));
            const height = Math.max(...lines.map((l) => l.length)) * 13.5 + 16;
            room(height + gap);
            row.forEach((_, i) => {
                const x = M + i * (width + gap);
                line(x, y, x + span, y);
                lines[i].forEach((value, j) => text(value, x, y + 17 + j * 13.5, { size: 9 }));
            });
            y += height + gap;
        }
        y += 16;
    };

    const callout = ({ text: message, tone }) => {
        const lines = wrap(message, CW - 28, 9, F.semi);
        const height = lines.length * 13.5 + 20;
        room(height + 12);
        const ink = tone === 'danger' ? DANGER : DEEP;
        rect(M, y, CW, height, tone === 'danger' ? '#f9e5e3' : MIST);
        lines.forEach((value, i) => text(value, M + 14, y + 19 + i * 13.5, { size: 9, font: F.semi, ink }));
        y += height + 18;
    };

    /* ---------------------------------------------------------------- assembly */
    const withContents = cover && sections.filter((s) => s.heading).length >= 3;
    let contentsPage = null;
    if (cover) {
        drawCover();
        if (withContents) { blankPage(); contentsPage = page; }
        addPage();
    } else {
        addPage();
        text(kicker, M, y - 2, { size: 9.5, font: F.semi, ink: DEEP });
        y += 30;
        for (const value of wrap(title, CW, 27, F.display)) { text(value, M - 1, y, { size: 27, font: F.display, track: -0.5 }); y += 30; }
        const byline = [subtitle, period, `Made on ${stamp}`, preparedBy && `Made by ${preparedBy}`].filter(Boolean).join(',  ');
        for (const value of wrap(byline, CW, 8.4)) { text(value, M, y - 10, { size: 8.4, ink: SOFT }); y += 12; }
        y += 12;
    }

    const blocks = { kpis, table, bars, share, ranking, notes, callout };
    const NEED = { kpis: 200, bars: 290, share: 200, ranking: 150, table: 90, notes: 60, callout: 40 };
    for (const section of sections) {
        if (section.newPage && y > 100) { running = section.heading ?? running; addPage(); }
        heading(section, NEED[section.type]);
        blocks[section.type](section);
    }

    // Sign-off: what this copy is and how to check it. A report with a cover says so on its back cover instead.
    if (!cover) {
        room(64);
        line(M, y, W - M, y, GREEN, 0.8);
        text('End of report', M, y + 18, { size: 8, font: F.semi, ink: DEEP });
        text(reference, M, y + 33, { size: 9, font: F.mono });
        wrap('This code is made from the numbers above. If a number changes, the code changes too.', CW * 0.55, 7.6)
            .forEach((value, i) => text(value, W - M, y + 18 + i * 11, { size: 7.6, ink: SOFT, align: 'right' }));
    }

    if (contentsPage) {
        page = contentsPage;
        const panel = W * 0.37;
        rect(0, 0, panel, H, NIGHT);
        brand(coverImage ?? logoImage, M, 46, 26, WHITE);
        line(M, H * 0.17, M + 40, H * 0.17, LEAF, 2);
        text('Inside', M - 2, H * 0.17 + 46, { size: 44, font: F.display, ink: WHITE, track: -1.6 });
        text('this report', M - 1, H * 0.17 + 76, { size: 20, font: F.head, ink: MINT, track: -0.5 });
        wrap(title, panel - M - 26, 10, F.medium).forEach((value, i) => text(value, M, H * 0.17 + 108 + i * 15, { size: 10, font: F.medium, ink: PALE }));
        text('Click a line to jump to it.', M, H * 0.17 + 156, { size: 8.6, ink: PALE });
        const picture = coverData();
        if (picture?.values) skyline(picture.values, M, H - 270, panel - M - 24, 150, { faint: 0.06 });
        else if (picture) field(picture.split, picture.split.map((item, i) => toneOf(item, i, COVER_TONES, '#e5857f', '#e6b04a')), M, H - 270, panel - M - 24, 150, 20);
        line(M, H - 92, panel - 24, H - 92, WHITE, 0.6, 0.22);
        text('Report code', M, H - 70, { size: 8, ink: PALE });
        text(reference, M, H - 53, { size: 9.5, font: F.mono, ink: WHITE });

        const left = panel + 24;
        const wide = W - M + 14 - left;
        const step = Math.min(96, (H - 100) / contents.length);
        const start = Math.max(50, (H - step * contents.length) / 2);
        contents.forEach((entry, i) => {
            const top = start + i * step;
            const card = step - 8;
            rect(left, top, wide, card, i ? WHITE : MIST);
            if (i) line(left + 12, top - 4, left + wide - 12, top - 4);
            const middle = top + card / 2;
            text(String(entry.page - 2), left + 14, middle + 12, { size: 34, font: F.display, ink: GREEN, track: -1.4 });
            const x = left + 58;
            const room_ = wide - 58 - 40;
            const detailed = card >= 62;
            text(ellipsis(entry.label, room_, 13.5, F.head), x, middle - (detailed ? 13 : 2), { size: 13.5, font: F.head, track: -0.2 });
            if (detailed) text(ellipsis(entry.note, room_, 8.6, F.text), x, middle + 3, { size: 8.6, ink: SOFT });
            if (entry.figure) text(ellipsis(String(entry.figure), room_, 9.4, F.semi), x, middle + (detailed ? 20 : 14), { size: 9.4, font: F.semi, ink: DEEP });
            rect(left + wide - 32, middle - 10, 20, 20, NIGHT);
            text('→', left + wide - 22, middle + 3.6, { size: 10.5, font: F.semi, ink: MINT, align: 'center' });
            jump(contentsPage, left, top, wide, card, entry.target, entry.at);
        });
    }
    if (cover) drawBack();

    const pages = doc.getPages();
    const unnumbered = (cover ? 1 : 0) + (contentsPage ? 1 : 0);
    pages.forEach((current, index) => {
        if (index < unnumbered || (cover && index === pages.length - 1)) return;
        page = current;
        line(M, H - 40, W - M, H - 40);
        if (contentsPage) {
            text('Back to contents', W - M - 46, H - 23, { size: 7.4, font: F.semi, ink: DEEP, align: 'right' });
            jump(current, W - M - 46 - measure('Back to contents', 7.4, F.semi), H - 33, measure('Back to contents', 7.4, F.semi), 16, contentsPage);
            jump(current, M, 22, 80, 26, contentsPage);
        }
        text('Confidential', M, H - 24, { size: 7.4, font: F.semi, ink: DEEP });
        text(`${reference}   ·   ${stamp}`, W / 2, H - 24, { size: 6.6, ink: FAINT, align: 'center' });
        text(`${index - unnumbered + 1} / ${pages.length - unnumbered - (cover ? 1 : 0)}`, W - M, H - 23, { size: 8, font: F.mono, align: 'right' });
    });
    bookmark(contents);
    return doc.save();
}
