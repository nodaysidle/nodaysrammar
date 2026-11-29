/**
 * Live browser coverage for Fix All and Auto-Fix on Spacebar using the
 * closed-shadow UI's normal keyboard and pointer behavior.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBrowserPath } from './browser-path.js';
import { launchWithExtension, waitForExtensionWorker } from './launch-extension.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_PATH = path.resolve(__dirname, '..');
const BROWSER_BIN = resolveBrowserPath();
const fixture = fs.readFileSync(path.join(__dirname, 'test-page.html'), 'utf8');
const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(fixture);
});

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function clickBadge(page) {
  const point = await page.$eval('#test-textarea', (field) => {
    const rect = field.getBoundingClientRect();
    return { x: Math.max(5, rect.right - 20), y: Math.max(5, rect.bottom - 14) };
  });
  // The root is closed, so wait until the badge is what sits at that point (first check after the
  // worker starts also loads the dictionaries, so a fixed delay is too tight).
  await page.waitForFunction(
    ({ x, y }) => document.elementFromPoint(x, y)?.id === 'nodaysrammar-root',
    { timeout: 10000 },
    point
  );
  await page.mouse.click(point.x, point.y);
}

let browser;

try {
  const port = await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    });
  });
  browser = await launchWithExtension(EXT_PATH, {
    executablePath: BROWSER_BIN,
    headless: false
  });
  const { extId } = await waitForExtensionWorker(browser);
  const optionsPage = await browser.newPage();
  await optionsPage.goto(`chrome-extension://${extId}/options/options.html`, { waitUntil: 'domcontentloaded' });
  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ enabled: true, language: 'en', autoFix: false, blockedDomains: [] });
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#nodaysrammar-root');
  const textarea = await page.$('#test-textarea');
  await textarea.click();
  await textarea.type('teh and teh.');
  await wait(900);

  await clickBadge(page);
  // The first replacement receives focus when the closed-root dialog opens.
  // Two reverse tab steps (Close, then Fix all) reach Fix all.
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#test-textarea').value === 'the and the.');
  console.log('[PASS] Fix All applies multiple corrections through closed-root keyboard navigation');

  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ autoFix: true });
  });
  await page.$eval('#test-textarea', (field) => { field.value = ''; field.focus(); });
  await page.keyboard.type('teh');
  await wait(1600);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('#test-textarea').value === 'the ', { timeout: 4000 });
  console.log('[PASS] Auto-Fix replaces the current typo when Space is pressed');

  console.log('AUTO-FIX TESTS PASSED');
} catch (error) {
  console.error('AUTO-FIX TESTS FAILED:', error?.message || error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
