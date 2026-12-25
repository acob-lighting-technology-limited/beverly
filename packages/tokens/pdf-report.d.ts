export type ReportColumn = { header: string; align?: 'left' | 'right' };

export type ReportSection = { heading?: string; newPage?: boolean } & (
    | { type: 'kpis'; items: { label: string; value: string; note?: string; tone?: 'danger' }[] }
    | { type: 'table'; columns: ReportColumn[]; rows: (string | number)[][]; totals?: (string | number)[]; empty?: string }
    | { type: 'bars'; points: { label: string; value: number }[]; format?: (value: number) => string }
    | { type: 'share'; items: { label: string; value: string; pct: number; tone?: 'danger' }[] }
    | { type: 'notes'; items: string[] }
    | { type: 'callout'; text: string; tone?: 'danger' }
);

export type ReportPdfOptions = {
    title: string;
    kicker?: string;
    subtitle?: string;
    period?: string;
    preparedBy?: string;
    cover?: boolean;
    orientation?: 'portrait' | 'landscape';
    sections: ReportSection[];
    /** PNG bytes: the dark lockup for white pages, the light one for the cover. */
    logo?: Uint8Array | null;
    coverLogo?: Uint8Array | null;
    ribbon?: readonly { color: string; weight: number }[] | null;
    generatedAt?: Date;
};

export declare function buildReportPdf(options: ReportPdfOptions): Promise<Uint8Array>;
