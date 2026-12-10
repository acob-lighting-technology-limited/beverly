/**
 * Writes the hatted Beverly logos next to this file. Needs `sharp`:
 *   NODE_PATH=<dir containing sharp> node packages/tokens/season/generate-logos.cjs
 */
const path = require('node:path');
const sharp = require('sharp');

const here = __dirname;
const brand = (f) => path.join(here, '../../../apps/battery-swap/public/brand', f);
const HAT = path.join(here, 'plush-santa-hat.png');
// The hat is mirrored so it flops left, away from the bowl of the b.
const HAT_BRIM = { x: 410 - 164, y: 223 }; // centre of the fur brim after mirroring the 410x350 hat

async function hatted(file, out, { x, y, width }) {
    const meta = await sharp(brand(file)).metadata();
    // x, y: where the brim sits, as fractions of the logo. width: hat width as a fraction of logo height.
    const scale = (meta.height * width) / 410;
    const hat = await sharp(HAT).flop().resize(Math.round(410 * scale), Math.round(350 * scale)).toBuffer();
    const left = Math.round(meta.width * x - HAT_BRIM.x * scale);
    const top = Math.round(meta.height * y - HAT_BRIM.y * scale);
    const padTop = Math.max(0, -top);
    const padLeft = Math.max(0, -left);
    await sharp({ create: { width: meta.width + padLeft, height: meta.height + padTop, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: brand(file), left: padLeft, top: padTop }, { input: hat, left: left + padLeft, top: top + padTop }])
        .png()
        .toBuffer()
        .then((buf) => sharp(buf).resize({ width: Math.min(900, meta.width + padLeft) }).png({ compressionLevel: 9, palette: true }).toFile(path.join(here, out)));
}

(async () => {
    const mark = { x: 0.34, y: 0.2, width: 0.42 };
    const lockup = { x: 0.07, y: 0.1, width: 0.55 };
    await hatted('beverly-mark.png', 'mark.png', mark);
    await hatted('beverly-mark-light.png', 'mark-light.png', mark);
    await hatted('beverly-lockup.png', 'lockup.png', lockup);
    await hatted('beverly-lockup-light.png', 'lockup-light.png', lockup);
    await hatted('beverly-lockup-white.png', 'lockup-white.png', lockup);
})();
