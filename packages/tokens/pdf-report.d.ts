/** `bar` draws each figure's share of the column's largest behind it. */
export type ReportColumn = { header: string; align?: 'left' | 'right'; bar?: boolean };

export type ReportSection = { heading?: string; summary?: string; newPage?: boolean } & (
    /** The first item leads, the next two sit beside it; `trend` draws its cells; `lede` is one written sentence above. */
    | { type: 'kpis'; items: { label: string; value: string; note?: string; tone?: 'danger' }[]; trend?: number[]; lede?: string }
    | { type: 'table'; columns: ReportColumn[]; rows: (string | number)[][]; totals?: (string | number)[]; empty?: string; groupBy?: number }
    | { type: 'bars'; points: { label: string; value: number }[]; format?: (value: number) => string }
    /** With `count` on every item, each square drawn is one of them. */
    | { type: 'share'; unit?: string; items: { label: string; value: string; pct: number; count?: number; tone?: 'danger' }[] }
    | { type: 'ranking'; items: { label: string; value: string; amount: number; note?: string }[]; limit?: number }
    | { type: 'notes'; items: string[] }
    | { type: 'callout'; text: string; tone?: 'danger' }
);

export type ReportFonts = Record<'regular' | 'medium' | 'semibold' | 'bold' | 'heading' | 'display' | 'mono', Uint8Array>;

export type ReportPdfOptions = {
    title: string;
    kicker?: string;
    subtitle?: string;
    period?: string;
    preparedBy?: string;
    cover?: boolean;
    /** The one figure shown on the cover. */
    headline?: { label: string; value: string; note?: string } | null;
    orientation?: 'portrait' | 'landscape';
    sections: ReportSection[];
    /** PNG bytes: the dark lockup for light pages, the white one for the cover. */
    logo?: Uint8Array | null;
    coverLogo?: Uint8Array | null;
    ribbon?: readonly { color: string; weight: number }[] | null;
    generatedAt?: Date;
};

export declare function validateReport(options: Pick<ReportPdfOptions, 'title' | 'sections'>): void;
export declare function buildReportPdf(options: ReportPdfOptions & { fonts: ReportFonts }): Promise<Uint8Array>;
