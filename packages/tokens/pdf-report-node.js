/** Brand fonts for reports built on the server. */
import { readFile } from 'node:fs/promises';

export async function loadReportFonts() {
    const [regular, medium, semibold, bold, heading, display, mono] = await Promise.all([
        readFile(new URL('./fonts/inter-400.ttf', import.meta.url)),
        readFile(new URL('./fonts/inter-500.ttf', import.meta.url)),
        readFile(new URL('./fonts/inter-600.ttf', import.meta.url)),
        readFile(new URL('./fonts/inter-700.ttf', import.meta.url)),
        readFile(new URL('./fonts/jakarta-600.ttf', import.meta.url)),
        readFile(new URL('./fonts/jakarta-800.ttf', import.meta.url)),
        readFile(new URL('./fonts/mono-500.ttf', import.meta.url)),
    ]);
    return { regular, medium, semibold, bold, heading, display, mono };
}
