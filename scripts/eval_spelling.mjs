/**
 * Spelling benchmark on held-out text (dev tool; never shipped).
 *   fix rate:    3,000 planted typos per language (swap / extra / missing / wrong letter, equal shares),
 *                share where the suggestion is exactly the original word.
 *   false alarms: share of correct lowercase words in held-out sentences that get any suggestion.
 *
 * Usage: node scripts/eval_spelling.mjs <corpora-dir> [context-file-name=train.json]
 *   <corpora-dir>/<lang>/test.txt   held-out Leipzig sentences (id<TAB>sentence)
 *   <corpora-dir>/<lang>/<context>  context model built from the other sentences
 * Variant: NODAYS_LEN_EXP=<n> overrides the length-penalty exponent (shipped: 1).
 */
import fs from 'node:fs';
import path from 'node:path';
import { SpellCorrector } from '../background/spell-corrector.js';

const [dir, contextName = 'train.json'] = process.argv.slice(2);
if (!dir) {
  console.error('Usage: node scripts/eval_spelling.mjs <corpora-dir> [context-file-name]');
  process.exit(1);
}
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ALPHABET = { en: 'abcdefghijklmnopqrstuvwxyz', it: 'abcdefghilmnopqrstuvzàèéìòù', sl: 'abcčdefghijklmnoprsštuvzž' };

for (const lang of ['en', 'it', 'sl']) {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, `models/dict-${lang}.json`), 'utf8'));
  const corrector = new SpellCorrector();
  corrector.loadDictionaryData(lang, dict);
  corrector.loadContextData(lang, JSON.parse(fs.readFileSync(path.join(dir, lang, contextName), 'utf8')));
  if (process.env.NODAYS_LEN_EXP) {
    const exp = Number(process.env.NODAYS_LEN_EXP);
    corrector.scoreCandidate = (word, cand, freq, dist) =>
      (freq || 0) / ((1 + dist) * Math.pow(1 + Math.abs(cand.length - word.length), exp));
  }

  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const A = ALPHABET[lang];
  const edits = [
    (w) => { const i = rnd(w.length - 1); return w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2); },
    (w) => { const i = rnd(w.length + 1); return w.slice(0, i) + A[rnd(A.length)] + w.slice(i); },
    (w) => { const i = rnd(w.length); return w.slice(0, i) + w.slice(i + 1); },
    (w) => { const i = rnd(w.length); return w.slice(0, i) + A[rnd(A.length)] + w.slice(i + 1); }
  ];

  const typos = [];
  const typos2 = []; // two edits, e.g. "hunder" for "hundred"
  let words = 0;
  let alarms = 0;
  const alarmSamples = [];
  for (const line of fs.readFileSync(path.join(dir, lang, 'test.txt'), 'utf8').split('\n')) {
    const sentence = line.split('\t')[1] || '';
    const tokens = sentence.split(' ');
    for (let i = 1; i < tokens.length - 1; i += 1) {
      const [p, w, n] = [tokens[i - 1].toLowerCase(), tokens[i], tokens[i + 1].toLowerCase()];
      if (!/^\p{Ll}+$/u.test(w) || !/^\p{L}+$/u.test(p) || !/^\p{L}+$/u.test(n)) continue;
      // False alarms: correct lowercase words (names/acronyms are skipped earlier by the engine).
      if (words < 30000) {
        words += 1;
        const got = corrector.suggest(w, lang, { prev: p, next: n });
        if (got) {
          alarms += 1;
          if (alarmSamples.length < 8) alarmSamples.push(`${w}→${got}`);
        }
      }
      if (typos.length < 3000 && /^\p{L}{3,9}$/u.test(w) && dict[w] && !rnd(5)) {
        const t = edits[typos.length % 4](w);
        if (t !== w && !corrector.isKnown(t, lang)) typos.push({ t, w, p, n });
      }
      if (typos2.length < 1000 && /^\p{L}{5,10}$/u.test(w) && dict[w] && !rnd(7)) {
        const t = edits[rnd(4)](edits[rnd(4)](w));
        if (t !== w && !corrector.isKnown(t, lang)) typos2.push({ t, w, p, n });
      }
    }
  }
  const t0 = performance.now();
  const fixed = typos.filter((c) => corrector.suggest(c.t, lang, { prev: c.p, next: c.n }) === c.w).length;
  const ms = (performance.now() - t0) / typos.length;
  const fixed2 = typos2.filter((c) => corrector.suggest(c.t, lang, { prev: c.p, next: c.n }) === c.w).length;
  console.log(
    `${lang}: fix rate ${(100 * fixed / typos.length).toFixed(1)}% (${typos.length} typos), ` +
    `two-edit ${(100 * fixed2 / typos2.length).toFixed(1)}% (${typos2.length}), ${ms.toFixed(1)} ms/word | ` +
    `false alarms ${(100 * alarms / words).toFixed(2)}% of ${words} correct words  e.g. ${alarmSamples.join(', ')}`
  );
}
