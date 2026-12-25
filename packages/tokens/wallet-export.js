const DANGEROUS_FORMULA = /^[\t\r ]*[=+\-@]/;

export function sanitizeSpreadsheetValue(value) {
    if (value === null || value === undefined) return '';
    const text = String(value);
    return DANGEROUS_FORMULA.test(text) ? `'${text}` : text;
}

function csvEscape(value) {
    const text = sanitizeSpreadsheetValue(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function isMoneyColumn(column, sampleRows = []) {
    if (column.aggregate === 'sum' || column.isMoney === true) return true;
    if (column.aggregate === 'none' || column.isMoney === false) return false;
    const header = String(column.header || '');
    const key = String(column.key || '');
    const hasCurrencySymbol = /[₦]|NGN|naira/i.test(header) || /_naira/i.test(key);
    const isNonMoney = /\b(kwh|units|reading|count|rate|percent|percentage|id|date|when|phone|meter)\b/i.test(header)
        || /(kwh|units|reading|count|rate|percent|percentage|id|date|when|phone|meter)/i.test(key);
    if (isNonMoney && !hasCurrencySymbol) return false;
    const isMoneyName = hasCurrencySymbol
        || /\b(amount|gross|net|fee|fees|vat|balance|holds|available|paid|refund|credit|debit|payment|spent|value)\b/i.test(header)
        || /^(amount|gross|net|fee|fees|vat|balance|holds|available|paid|refund|credit|debit)/i.test(key);
    if (!isMoneyName) return false;
    if (sampleRows && sampleRows.length > 0) {
        for (const row of sampleRows) {
            const raw = column.value(row);
            if (raw === null || raw === undefined || raw === '' || raw === '—' || raw === '-') continue;
            const clean = String(raw).replace(/[^0-9.-]/g, '');
            if (clean === '' || !Number.isFinite(parseFloat(clean))) return false;
        }
    }
    return true;
}

export function parseMoneyNumber(raw) {
    if (raw === null || raw === undefined || raw === '' || raw === '—' || raw === '-') return 0;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    let text = String(raw).trim();
    const isParenNegative = /^\(.*\)$/.test(text);
    text = text.replace(/[^0-9.-]/g, '');
    let parsed = parseFloat(text);
    if (!Number.isFinite(parsed)) return 0;
    if (isParenNegative && parsed > 0) parsed = -parsed;
    return parsed;
}

export function formatMoneyTotal(sum, sampleValue) {
    const s = String(sampleValue ?? '');
    if (s.includes('₦')) {
        const absVal = Math.abs(sum);
        const formatted = absVal.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return sum < 0 ? `-₦${formatted}` : `₦${formatted}`;
    }
    if (/^NGN\b/i.test(s.trim())) {
        return `NGN ${sum.toFixed(2)}`;
    }
    return sum.toFixed(2);
}

export function rowsToCsv(rows, columns, options = {}) {
    const includeTotals = typeof options === 'boolean' ? options : Boolean(options?.includeTotals);
    const header = columns.map((column) => csvEscape(column.header)).join(',');
    const body = rows.map((row) => columns.map((column) => csvEscape(column.value(row))).join(','));

    if (includeTotals && rows.length > 0) {
        const moneyColIndices = new Set();
        columns.forEach((column, index) => {
            if (isMoneyColumn(column, rows)) moneyColIndices.add(index);
        });

        if (moneyColIndices.size > 0) {
            let labelIndex = columns.findIndex((_, index) => !moneyColIndices.has(index));
            if (labelIndex === -1) labelIndex = 0;

            const totalCells = columns.map((column, index) => {
                if (moneyColIndices.has(index)) {
                    let sum = 0;
                    let firstSample = null;
                    for (const row of rows) {
                        const val = column.value(row);
                        if (firstSample === null && val !== null && val !== undefined && val !== '') {
                            firstSample = val;
                        }
                        sum += parseMoneyNumber(val);
                    }
                    return csvEscape(formatMoneyTotal(sum, firstSample));
                }
                if (index === labelIndex) {
                    return csvEscape('Total');
                }
                return '';
            });

            body.push(totalCells.join(','));
        }
    }

    return [header, ...body].join('\r\n');
}

export function exportTimestamp(date = new Date()) {
    return date.toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

export function downloadBlob(blob, filename) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') {
        throw new Error('Downloads require a browser.');
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCsv(filenameBase, rows, columns, options = {}) {
    if (!rows.length) throw new Error('No records available.');
    const csv = rowsToCsv(rows, columns, options);
    downloadBlob(
        new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }),
        `${filenameBase}-${exportTimestamp()}.csv`,
    );
}

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function uint16(value) {
    return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function uint32(value) {
    return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

function concatBytes(parts) {
    const size = parts.reduce((total, part) => total + part.length, 0);
    const output = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { output.set(part, offset); offset += part.length; }
    return output;
}

// ZIP "store" mode avoids a dependency while producing standards-compatible archives.
function buildZip(files) {
    const encoder = new TextEncoder();
    const local = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
        const name = encoder.encode(file.name);
        const data = encoder.encode(file.text);
        const crc = crc32(data);
        const header = concatBytes([
            uint32(0x04034b50), uint16(20), uint16(0), uint16(0), uint16(0), uint16(0),
            uint32(crc), uint32(data.length), uint32(data.length), uint16(name.length), uint16(0), name,
        ]);
        local.push(header, data);
        central.push(concatBytes([
            uint32(0x02014b50), uint16(20), uint16(20), uint16(0), uint16(0), uint16(0), uint16(0),
            uint32(crc), uint32(data.length), uint32(data.length), uint16(name.length), uint16(0), uint16(0),
            uint16(0), uint16(0), uint32(0), uint32(offset), name,
        ]));
        offset += header.length + data.length;
    }
    const centralBytes = concatBytes(central);
    return concatBytes([...local, centralBytes, concatBytes([
        uint32(0x06054b50), uint16(0), uint16(0), uint16(files.length), uint16(files.length),
        uint32(centralBytes.length), uint32(offset), uint16(0),
    ])]);
}

export function buildDailyCsvZip(filenameBase, rows, columns, dateValue, options = {}) {
    if (!rows.length) throw new Error('No records available.');
    const grouped = new Map();
    for (const row of rows) {
        const raw = dateValue(row);
        const parsed = raw ? new Date(raw) : null;
        if (!parsed || Number.isNaN(parsed.getTime())) throw new Error('Daily exports require a valid date for every record.');
        const day = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
        const bucket = grouped.get(day) ?? [];
        bucket.push(row);
        grouped.set(day, bucket);
    }
    const files = [...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, records]) => ({ name: `${filenameBase}-${day}.csv`, text: '\uFEFF' + rowsToCsv(records, columns, options) }));
    return buildZip(files);
}

export function exportCsvByDayZip(filenameBase, rows, columns, dateValue, options = {}) {
    downloadBlob(new Blob([buildDailyCsvZip(filenameBase, rows, columns, dateValue, options)], { type: 'application/zip' }), `${filenameBase}-daily-${exportTimestamp()}.zip`);
}

/** Rows and columns as a report table, with a totals row for money columns when asked. */
export function reportTable(rows, columns, includeTotals = true) {
    const cells = rows.map((row) => columns.map((column) => String(column.value(row) ?? '')));
    const money = columns.map((column) => isMoneyColumn(column, rows));
    const totals = includeTotals && money.some(Boolean)
        ? columns.map((column, index) => {
            if (!money[index]) return index === money.indexOf(false) ? 'Total' : '';
            const values = rows.map((row) => column.value(row));
            return formatMoneyTotal(values.reduce((sum, value) => sum + parseMoneyNumber(value), 0), values.find((value) => value !== null && value !== undefined && value !== ''));
        })
        : undefined;
    return { columns: columns.map((column, index) => ({ header: column.header, ...(money[index] ? { align: 'right' } : {}) })), rows: cells, totals };
}

export async function printPdf({ title, subtitle = '', rows, columns, meta = [], includeTotals = true }) {
    if (!rows.length) throw new Error('No records available.');
    const { downloadBrandedPdf } = await import('./pdf-report-browser.js');
    const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report';
    await downloadBrandedPdf({
        title,
        subtitle,
        kicker: 'Beverly Wallet record',
        sections: [
            { type: 'kpis', items: [{ label: 'Records', value: rows.length.toLocaleString('en-NG') }, ...meta] },
            { type: 'table', heading: 'Records', ...reportTable(rows, columns, includeTotals) },
        ],
    }, `beverly-${slug}-${exportTimestamp()}.pdf`);
}
