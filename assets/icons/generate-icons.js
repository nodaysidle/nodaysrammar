/**
 * assets/icons/generate-icons.js
 * Renders assets/logo/*.svg to the toolbar/store PNGs with the local Chromium (puppeteer-core),
 * so icons stay reproducible from the SVG source. 16/32 px use the simplified small variant.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { resolveBrowserPath } from '../../tests/browser-path.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOGO_DIR = path.resolve(__dirname, '../logo');
const SIZES = { 16: 'logo-small.svg', 32: 'logo-small.svg', 48: 'logo.svg', 128: 'logo.svg' };

const browser = await puppeteer.launch({ executablePath: resolveBrowserPath(), headless: true, pipe: true });
try {
  const page = await browser.newPage();
  for (const [size, file] of Object.entries(SIZES)) {
    const svg = fs.readFileSync(path.join(LOGO_DIR, file), 'utf8');
    await page.setViewport({ width: Number(size), height: Number(size), deviceScaleFactor: 1 });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`
    );
    const out = path.join(__dirname, `icon-${size}.png`);
    await page.screenshot({ path: out, omitBackground: true });
    console.log(`Generated ${out}`);
  }
} finally {
  await browser.close();
}
