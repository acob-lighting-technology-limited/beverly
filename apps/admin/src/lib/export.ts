/**
 * Client-side export helpers — CSV + printable PDF.
 *
 * CSV is built in-browser from already-loaded rows (admin tables are capped at
 * a few hundred rows server-side). For server-streamed CSV (audit, reports) use
 * downloadAuthedCsv, which attaches the staff bearer token.
 */
import { API_BASE, STAFF_PORTAL_HEADERS } from './api';
import { formatMoneyTotal, isMoneyColumn, parseMoneyNumber } from '@beverly/tokens/wallet-export';

export type Column<T> = {
    key: string;
    header: string;
    value: (row: T) => unknown;
    aggregate?: 'sum' | 'none';
    isMoney?: boolean;
};

export type ExportOptions = {
    includeTotals?: boolean;
};

function csvEscape(value: unknown): string {
    if (value === null || value === undefined) return '';
    const raw = typeof value === 'string' ? value : String(value);
    const s = /^[\t\r ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function rowsToCsv<T>(rows: T[], columns: Column<T>[], options?: ExportOptions | boolean): string {
    const includeTotals = typeof options === 'boolean' ? options : Boolean(options?.includeTotals);
    const head = columns.map((c) => csvEscape(c.header)).join(',');
    const body = rows.map((row) => columns.map((c) => csvEscape(c.value(row))).join(','));

    if (includeTotals && rows.length > 0) {
        const moneyColIndices = new Set<number>();
        columns.forEach((column, index) => {
            if (isMoneyColumn(column, rows)) moneyColIndices.add(index);
        });

        if (moneyColIndices.size > 0) {
            let labelIndex = columns.findIndex((_, index) => !moneyColIndices.has(index));
            if (labelIndex === -1) labelIndex = 0;

            const totalCells = columns.map((column, index) => {
                if (moneyColIndices.has(index)) {
                    let sum = 0;
                    let firstSample: unknown = null;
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

    return [head, ...body].join('\r\n');
}

function timestamp(): string {
    return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

function triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportCsv<T>(filenameBase: string, rows: T[], columns: Column<T>[], options?: ExportOptions | boolean): void {
    const opts = options !== undefined ? options : { includeTotals: true };
    const csv = rowsToCsv(rows, columns, opts);
    triggerDownload(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), `${filenameBase}-${timestamp()}.csv`);
}

/** Fetch a server CSV endpoint with the staff token and save it. */
export function downloadAuthedCsv(path: string, filenameBase: string): Promise<void> {
    return downloadAuthedFile(path, filenameBase, 'csv');
}

/** Fetch a server file with the staff token and save it under a timestamped name. */
export async function downloadAuthedFile(path: string, filenameBase: string, extension: string): Promise<void> {
    const token = localStorage.getItem('beverly.staff.access_token');
    const res = await fetch(`${API_BASE}${path}`, {
        headers: token ? { ...STAFF_PORTAL_HEADERS, Authorization: `Bearer ${token}` } : { ...STAFF_PORTAL_HEADERS },
        credentials: 'include',
    });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    triggerDownload(blob, `${filenameBase}-${timestamp()}.${extension}`);
}

export type PdfTable = {
    title: string;
    columns: string[];
    rows: (string | number)[][];
};

export type PdfDoc = {
    title: string;
    subtitle?: string;
    meta?: { label: string; value: string }[];
    tables?: PdfTable[];
};

/** A table report, saved as a PDF file in the shared Beverly report design. */
export async function printPdf(doc: PdfDoc): Promise<void> {
    const { downloadBrandedPdf } = await import('@beverly/tokens/pdf-report-browser');
    const slug = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report';
    await downloadBrandedPdf({
        title: doc.title,
        subtitle: doc.subtitle,
        kicker: 'Beverly Wallet record',
        preparedBy: 'Beverly Wallet Admin',
        sections: [
            ...(doc.meta?.length ? [{ type: 'kpis' as const, items: doc.meta }] : []),
            ...(doc.tables ?? []).map((t) => ({ type: 'table' as const, heading: t.title, columns: t.columns.map((header) => ({ header })), rows: t.rows })),
        ],
    }, `beverly-${slug}-${timestamp()}.pdf`);
}
