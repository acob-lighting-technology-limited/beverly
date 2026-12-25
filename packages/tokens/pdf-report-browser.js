/** Builds a report in the browser and saves it as a file: no print window, so no pop-up blocker can refuse it. */
import { buildReportPdf } from './pdf-report.js';
import { RIBBON } from './season-window.js';
import { downloadBlob } from './wallet-export.js';

/** The brand files are far larger than a page needs, so they are scaled down before being embedded. */
async function bytes(url) {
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
    const [logo, coverLogo] = await Promise.all([
        bytes('/brand/beverly-lockup.png'),
        options.cover ? bytes('/brand/beverly-lockup-white.png') : null,
    ]);
    const pdf = await buildReportPdf({ ...options, logo, coverLogo, ribbon: seasonal ? RIBBON : null });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), filename);
}
