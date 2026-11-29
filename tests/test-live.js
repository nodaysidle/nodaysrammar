/**
 * Live Chromium coverage for closed-root UI interaction, text replacement,
 * and blocklist lifecycle behavior.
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

async function clickBadge(page, selector) {
  const point = await page.$eval(selector, (field) => {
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
  const closedRoot = await page.$eval('#nodaysrammar-root', (host) => host.shadowRoot === null);
  assert.equal(closedRoot, true, 'overlay host exposes no open shadow root');
  console.log('[PASS] Overlay is encapsulated in a closed Shadow DOM');

  const textarea = await page.$('#test-textarea');
  await textarea.click();
  await textarea.type('This is a apple.');
  await wait(900);
  await clickBadge(page, '#test-textarea');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#test-textarea').value === 'This is an apple.');
  console.log('[PASS] Closed-root suggestion can be accepted through normal pointer and keyboard input');

  // The word still being typed is not flagged; it shows once the caret leaves it.
  const badgeAt = () => page.$eval('#test-textarea', (field) => {
    const rect = field.getBoundingClientRect();
    return document.elementFromPoint(rect.right - 20, rect.bottom - 14)?.id === 'nodaysrammar-root';
  });
  await page.$eval('#test-textarea', (field) => { field.value = ''; field.focus(); });
  await page.keyboard.type('I recieve');
  await wait(1500);
  assert.equal(await badgeAt(), false, 'no badge while the misspelled word is still being typed');
  await page.keyboard.type(' ');
  await page.waitForFunction(() => {
    const rect = document.querySelector('#test-textarea').getBoundingClientRect();
    return document.elementFromPoint(rect.right - 20, rect.bottom - 14)?.id === 'nodaysrammar-root';
  }, { timeout: 10000 });
  console.log('[PASS] Word being typed is held back until the caret leaves it');

  await page.evaluate(() => {
    const editor = document.querySelector('#test-contenteditable');
    editor.innerHTML = '<span id="rich-before">Keep this. </span><strong id="rich-error">teh</strong><em id="rich-after"> after text.</em>';
    window.richBeforeNode = document.querySelector('#rich-before');
    window.richErrorNode = document.querySelector('#rich-error');
    window.richAfterNode = document.querySelector('#rich-after');
    window.replacementEvents = { input: 0, change: 0 };
    editor.addEventListener('input', () => { window.replacementEvents.input += 1; });
    editor.addEventListener('change', () => { window.replacementEvents.change += 1; });
  });
  const richEditor = await page.$('#test-contenteditable');
  await richEditor.click();
  // Focus alone never checks and page-script input is ignored: really type (and undo) at the end,
  // then count only the replacement's events.
  await page.keyboard.down('Control');
  await page.keyboard.press('End');
  await page.keyboard.up('Control');
  await page.keyboard.type('x');
  await page.keyboard.press('Backspace');
  await page.evaluate(() => { window.replacementEvents = { input: 0, change: 0 }; });
  await wait(900);
  await clickBadge(page, '#test-contenteditable');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#rich-error')?.textContent === 'the');
  const richResult = await page.evaluate(() => ({
    beforePreserved: window.richBeforeNode.isConnected && window.richBeforeNode.textContent === 'Keep this. ',
    afterPreserved: window.richAfterNode.isConnected && window.richAfterNode.textContent === ' after text.',
    sameErrorNode: window.richErrorNode === document.querySelector('#rich-error'),
    events: window.replacementEvents
  }));
  assert.equal(richResult.beforePreserved, true, 'content before the replaced range remains intact');
  assert.equal(richResult.afterPreserved, true, 'content after the replaced range remains intact');
  assert.equal(richResult.sameErrorNode, true, 'targeted replacement retains the surrounding rich-text node');
  assert.ok(richResult.events.input > 0, 'contenteditable replacement dispatches input');
  assert.ok(richResult.events.change > 0, 'contenteditable replacement dispatches change');
  console.log('[PASS] Contenteditable correction replaces only its target and dispatches compatibility events');

  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ blockedDomains: ['127.0.0.1'] });
  });
  await page.waitForFunction(() => !document.querySelector('#nodaysrammar-root'));
  await page.$eval('#test-textarea', (field) => { field.value = ''; field.focus(); });
  await page.keyboard.type('teh ');
  await wait(500);
  assert.equal(await page.$('#nodaysrammar-root'), null, 'blocked host does not recreate the overlay after input');
  console.log('[PASS] Adding the current host to the blocklist removes the overlay and keeps it absent');

  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ blockedDomains: [] });
  });
  await page.waitForSelector('#nodaysrammar-root');
  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ enabled: false });
  });
  await page.waitForFunction(() => !document.querySelector('#nodaysrammar-root'));
  await optionsPage.evaluate(async () => {
    await chrome.storage.sync.set({ enabled: true });
  });
  await page.waitForSelector('#nodaysrammar-root');
  console.log('[PASS] Removing the block and toggling enablement cleanly recreate the overlay');

  console.log('LIVE CONTENT TESTS PASSED');
} catch (error) {
  console.error('LIVE CONTENT TESTS FAILED:', error?.message || error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}
