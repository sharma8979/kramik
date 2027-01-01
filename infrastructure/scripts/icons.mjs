// Draws the app icons from the logo. Run it again after changing the logo: pnpm icons
import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { readFileSync, writeFileSync } from 'node:fs';

const dir = process.argv[2] ?? 'apps/web/public';
const logo = readFileSync(`${dir}/icon.svg`, 'utf8');
const blue = '#2563EB';
/** Phones cut icons into circles and squares of their own, so the logo stays inside the middle 80 percent. */
const full = logo.replace(/ rx="\d+"/, '').replace('viewBox="0 0 64 64"', 'viewBox="-8 -8 80 80"');
const filled = full.replace('<rect ', `<rect x="-8" y="-8" width="80" height="80" fill="${blue}"/><rect `);
const png = (svg, size) =>
  sharp(Buffer.from(svg), { density: 72 * (size / 64) })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

writeFileSync(`${dir}/icon-192.png`, await png(logo, 192));
writeFileSync(`${dir}/icon-512.png`, await png(logo, 512));
writeFileSync(`${dir}/icon-maskable-512.png`, await png(filled, 512));
writeFileSync(`${dir}/apple-touch-icon.png`, await png(filled, 180));
