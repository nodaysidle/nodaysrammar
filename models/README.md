# Models — NODAYSIDLE nodaysrammar

This folder holds the on-device assets used by the small JS classifier and spell checker:

| File | Role |
| --- | --- |
| `vocab-en.json` / `vocab-it.json` / `vocab-sl.json` | Fixed per-token label tables + embedding weights + correction maps |
| `dict-en.json` / `dict-it.json` / `dict-sl.json` | ~35,000-word frequency dictionaries for Levenshtein suggestions |
| `context-en.json` / `context-it.json` / `context-sl.json` | Word-pair counts that rank spelling candidates by their neighbours ("away fom the" → from), plus valid word forms the dictionary lacks ("kmetu", "api") |

## How the label tables are built

`scripts/generate_real_models.py` generates the `vocab-*.json` files with **deterministic random weights (numpy seed 42)** and **forced class labels** for known misspellings/grammar tokens. They are **not trained** and are not ONNX/WASM models. Identity entries are excluded from the correction maps and treated as known-good words at runtime.

The runtime forward pass (in `background/model-loader.js`) is plain JavaScript:

```
Gather(E) → Linear(32→64) + ReLU → Linear(64→5) → argmax
```

Classes: `OK`, `SPELL`, `GRAMMAR`, `PREP`, `PUNCT`.

The runtime combines these fixed token tables with dictionaries and hand-written grammar rules. Language detection uses lightweight local heuristics; model generalization and language detection accuracy have not been benchmarked, and short or mixed-language text can be misclassified.

Regenerate:

```bash
python3 scripts/generate_real_models.py
```

## How the context files are built

`scripts/build_context_model.py` counts neighbouring word pairs in the Wikipedia sentence sets of the
[Leipzig Corpora Collection](https://wortschatz-leipzig.de/en/download) (D. Goldhahn, T. Eckart,
U. Quasthoff, LREC 2012): `eng_wikipedia_2016_300K`, `ita_wikipedia_2021_300K`, `slv_wikipedia_2021_300K`.
Only counts are kept, for words already in `dict-*.json`, and only pairs seen at least 5 times; no
sentence text is shipped. The underlying text is Wikipedia content, CC BY-SA 4.0.

It also lists every non-dictionary word seen at least 3 times ("k"): inflected forms and terms that
count as correct but are never offered as corrections.

At runtime each candidate's score is multiplied by how much more often it appears beside its
neighbours than chance predicts (smoothed PMI ratio, each side clamped to 0.05–100).

Measured with `node scripts/eval_spelling.mjs <corpora-dir>` (context built from 270K sentences,
3,000 planted typos and 30,000 correct words from the other 30K):

| | typos fixed (before → now) | correct words flagged (before → now) |
|---|---|---|
| EN | 81.0 % → 91.3 % | 1.77 % → 0.26 % |
| IT | 69.1 % → 91.4 % | 2.24 % → 0.74 % |
| SL | 71.0 % → 90.0 % | 4.83 % → 1.56 % |

Memory: roughly 20–30 MB per loaded language in the service worker.

```bash
python3 scripts/build_context_model.py en eng_wikipedia_2016_300K-sentences.txt
python3 scripts/build_context_model.py it ita_wikipedia_2021_300K-sentences.txt
python3 scripts/build_context_model.py sl slv_wikipedia_2021_300K-sentences.txt
```
