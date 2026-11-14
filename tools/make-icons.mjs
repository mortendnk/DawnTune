// Erzeugt die Icon-Quellen aus einem SVG-Motiv: public/icon.svg (Web), assets/*.png (Capacitor: Android-Icons/Splash).
// Danach: npx pwa-assets-generator (PWA-PNGs) und npx capacitor-assets generate --android.
import { mkdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';

const BG = '#0e0f11';
const ACCENT = '#4fd1c5';

// EQ-Kurve mit drei Bandpunkten; Koordinaten im 100er-Raster, zentriert in der Android-Safe-Zone (66 %).
const motif = (scale = 1) => `
  <g transform="translate(50 50) scale(${scale}) translate(-50 -50)">
    <path d="M14 58 C26 58 28 34 39 34 S51 70 62 64 S76 42 86 42" fill="none" stroke="${ACCENT}" stroke-width="7" stroke-linecap="round"/>
    <circle cx="39" cy="34" r="6" fill="${BG}" stroke="${ACCENT}" stroke-width="4"/>
    <circle cx="62" cy="64" r="6" fill="${BG}" stroke="${ACCENT}" stroke-width="4"/>
    <circle cx="86" cy="42" r="6" fill="${ACCENT}"/>
  </g>`;

const svg = (body, { bg = true, rounded = false } = {}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  ${bg ? `<rect width="100" height="100" ${rounded ? 'rx="22"' : ''} fill="${BG}"/>` : ''}${body}</svg>`;

mkdirSync('assets', { recursive: true });
writeFileSync('public/icon.svg', svg(motif(1), { rounded: true }) + '\n');

const png = (s, size, file) => sharp(Buffer.from(s), { density: 1200 }).resize(size, size).png().toFile(file);
await png(svg(motif(0.86)), 1024, 'assets/icon-only.png');
await png(svg(motif(0.62), { bg: false }), 1024, 'assets/icon-foreground.png');
await png(svg(''), 1024, 'assets/icon-background.png');
await png(svg(motif(0.18)), 2732, 'assets/splash.png');
await png(svg(motif(0.18)), 2732, 'assets/splash-dark.png');
console.log('Icons erzeugt');
