#!/usr/bin/env python3
"""
Build models/context-{lang}.json: word-pair (bigram) counts used on-device to rank spelling
candidates by their neighbours ("for" vs "four" before "hundred").

Input: a Leipzig Corpora Collection sentences file (id<TAB>sentence), e.g. the Wikipedia sets:
  https://downloads.wortschatz-leipzig.de/corpora/eng_wikipedia_2016_300K.tar.gz
  https://downloads.wortschatz-leipzig.de/corpora/ita_wikipedia_2021_300K.tar.gz
  https://downloads.wortschatz-leipzig.de/corpora/slv_wikipedia_2021_300K.tar.gz
Only counts of words already in models/dict-{lang}.json are kept; no corpus text is shipped.

Also lists valid word forms the dictionary lacks (inflections like Slovenian "kmetu", terms like
"api"): words seen at least min_known times. They count as correct but are never suggested.

Usage: python3 scripts/build_context_model.py <lang> <sentences.txt> [min_count=5] [min_known=3]
Output: {"n": tokens, "u": {word: count}, "b": {"w1 w2": count}, "k": [extra known words]}
"""
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Same word shape as the runtime tokenizer (background/model-loader.js tokenize).
WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*")


def build(lang, sentences_path, min_count=5, min_known=3):
    vocab = set(json.loads((ROOT / f"models/dict-{lang}.json").read_text(encoding="utf-8")))
    unigrams, bigrams, others, total = Counter(), Counter(), Counter(), 0
    with open(sentences_path, encoding="utf-8") as handle:
        for line in handle:
            sentence = line.split("\t", 1)[-1]
            words = [w.replace("’", "'").lower() for w in WORD.findall(sentence)]
            total += len(words)
            for i, word in enumerate(words):
                if word not in vocab:
                    others[word] += 1
                    continue
                unigrams[word] += 1
                if i + 1 < len(words) and words[i + 1] in vocab:
                    bigrams[f"{word} {words[i + 1]}"] += 1
    kept = {pair: count for pair, count in bigrams.items() if count >= min_count}
    used = {w for pair in kept for w in pair.split(" ")}
    return {
        "n": total,
        "u": {w: c for w, c in unigrams.items() if w in used},
        "b": dict(sorted(kept.items(), key=lambda item: -item[1])),
        "k": sorted(w for w, c in others.items() if c >= min_known and len(w) > 1),
    }


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    lang, path = sys.argv[1], sys.argv[2]
    model = build(
        lang,
        path,
        int(sys.argv[3]) if len(sys.argv) > 3 else 5,
        int(sys.argv[4]) if len(sys.argv) > 4 else 3,
    )
    out = ROOT / f"models/context-{lang}.json"
    out.write_text(json.dumps(model, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{out}: {len(model['b'])} pairs, {len(model['k'])} extra forms, {model['n']} tokens, "
          f"{out.stat().st_size // 1024} KB")
