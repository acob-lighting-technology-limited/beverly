/** Builds a report in the browser and saves it as a file: no print window, so no pop-up blocker can refuse it. */
import { buildReportPdf } from './pdf-report.js';
import { RIBBON } from './season-window.js';
import { downloadBlob } from './wallet-export.js';

const FONTS = {
    regular: new URL('./fonts/inter-400.ttf', import.meta.url).href,
    medium: new URL('./fonts/inter-500.ttf', import.meta.url).href,
    semibold: new URL('./fonts/inter-600.ttf', import.meta.url).href,
    bold: new URL('./fonts/inter-700.ttf', import.meta.url).href,
    heading: new URL('./fonts/jakarta-600.ttf', import.meta.url).href,
    display: new URL('./fonts/jakarta-800.ttf', import.meta.url).href,
    mono: new URL('./fonts/mono-500.ttf', import.meta.url).href,
};

/** A report without its typefaces would be a different document, so a failed font load is an error. */
async function loadFonts() {
    const entries = await Promise.all(Object.entries(FONTS).map(async ([name, url]) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error('The report fonts could not be loaded. Check your connection and try again.');
        return [name, new Uint8Array(await response.arrayBuffer())];
    }));
    return Object.fromEntries(entries);
}

/** The brand files are far larger than a page needs, so they are scaled down before being embedded. */
async function logoBytes(url) {
    try {
        const response = await fetch(url);
        if (!response.ok) return null;
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(560, bitmap.width);
        canvas.height = Math.round((bitmap.height * canvas.width) / bitmap.width);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        return png ? new Uint8Array(await png.arrayBuffer()) : null;
    } catch {
        return null;
    }
}

export async function downloadBrandedPdf(options, filename) {
    const seasonal = Boolean(document.documentElement.dataset.season);
    const [fonts, logo, coverLogo] = await Promise.all([
        loadFonts(),
        logoBytes('/brand/beverly-lockup.png'),
        options.cover ? logoBytes('/brand/beverly-lockup-white.png') : null,
    ]);
    const pdf = await buildReportPdf({ ...options, fonts, logo, coverLogo, ribbon: seasonal ? RIBBON : null });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), filename);
}
