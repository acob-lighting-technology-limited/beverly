import assert from 'node:assert/strict';
import { buildReportPdf, validateReport } from '../packages/tokens/pdf-report.js';
import { loadReportFonts } from '../packages/tokens/pdf-report-node.js';

assert.throws(() => validateReport({ title: '', sections: [] }), /needs a title/);
assert.throws(() => validateReport({ title: 'A', sections: [{ type: 'table', columns: [{ header: 'x' }], rows: [['1', '2']] }] }), /2 cells for 1 columns/);
assert.throws(() => validateReport({ title: 'A', sections: [{ type: 'bars', points: [{ label: 'x', value: NaN }] }] }), /not a number/);

const fonts = await loadReportFonts();
const table = (heading) => ({ type: 'table', heading, columns: [{ header: 'Name' }, { header: 'Amount' }], rows: [['Adébáyọ̀ Ọlátúnjí', '₦1,500.00']] });
const options = { title: 'Engine check', cover: true, fonts, generatedAt: new Date('2026-01-01T00:00:00Z'), sections: [table('First'), table('Second'), table('Third')] };

const bytes = await buildReportPdf(options);
const lib = await import('../packages/tokens/node_modules/pdf-lib/cjs/index.js');
const doc = await lib.default.PDFDocument.load(bytes);
const pages = doc.getPages();
const annotations = (page) => page.node.Annots()?.size() ?? 0;

// Cover, contents, one body page, back cover.
assert.equal(pages.length, 4);
assert.equal(annotations(pages[1]), 3, 'each contents line is clickable');
assert.equal(annotations(pages[2]), 2, 'body pages lead back to the contents');
assert.ok(doc.catalog.get(lib.default.PDFName.of('Outlines')), 'sections are listed as bookmarks');

// The same numbers give the same report code; a changed number does not.
const code = async (sections) => (await lib.default.PDFDocument.load(await buildReportPdf({ ...options, sections }))).getSubject().split('· ')[1];
const same = await code(options.sections);
assert.equal(same, doc.getSubject().split('· ')[1]);
assert.notEqual(await code([table('First'), table('Second'), table('Changed')]), same);

console.log(JSON.stringify({ status: 'report engine passed' }));
