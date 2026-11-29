/**
 * background/inference-engine.js
 * On-device multilingual grammar and spell analysis engine.
 * Combines a small JS token classifier (vocab label tables) with dictionaries and regex rules.
 * Generates structured corrections: { start, end, original, replacement, message, ruleId }
 */

// High-frequency English misspellings to guarantee instant real-time catch
const COMMON_EN_MISSPELLINGS = Object.assign(Object.create(null), {
  beautifull: 'beautiful',
  teh: 'the',
  recieve: 'receive',
  recieved: 'received',
  seperate: 'separate',
  seperated: 'separated',
  definately: 'definitely',
  untill: 'until',
  goverment: 'government',
  tommorow: 'tomorrow',
  wierd: 'weird',
  alot: 'a lot',
  alright: 'all right',
  truely: 'truly',
  beleive: 'believe',
  calender: 'calendar',
  neccessary: 'necessary',
  embarass: 'embarrass',
  accomodate: 'accommodate',
  occured: 'occurred',
  occurence: 'occurrence',
  begining: 'beginning',
  enviroment: 'environment',
  suprise: 'surprise',
  succesful: 'successful',
  realy: 'really',
  dont: "don't",
  doesnt: "doesn't",
  wont: "won't",
  cant: "can't",
  isnt: "isn't",
  arent: "aren't"
});

/** Words with silent H (vowel sound) that take "an" */
const EN_SILENT_H = /^(hour|honest|honor|honour|heir|herb)s?$/i;
/** Letter-vowel start that is actually a consonant sound (use "a") */
const EN_CONSONANT_SOUND_EXCEPTION = /^(uni(vers|form|que)|use|one|eu|user|unique|european)/i;

function englishTakesAn(word) {
  const w = String(word || '').toLowerCase();
  if (EN_SILENT_H.test(w)) return true;
  if (EN_CONSONANT_SOUND_EXCEPTION.test(w)) return false;
  return /^[aeiou]/i.test(w);
}

import { normalizeApostrophes, SpellCorrector } from './spell-corrector.js';

/**
 * Names, acronyms and product terms (Claude, MCP, API, GitHub, iPhone) are never dictionary-guessed:
 * ALL CAPS, inner capitals, or a Capitalized word that does not start a sentence.
 * Explicit typo tables (teh → the) still apply to them.
 */
function looksLikeNameOrTerm(text, tok) {
  const word = tok.token;
  if (word.length > 1 && /\p{Lu}/u.test(word.slice(1))) return true;
  if (!/^\p{Lu}/u.test(word)) return false;
  const before = text.slice(0, tok.start).trimEnd();
  return before.length > 0 && !/[.!?:\n"“«(]$/.test(before);
}

/**
 * Lowercase neighbouring words for context ranking; only words joined by plain spaces count,
 * so a full stop or comma breaks the context.
 */
function neighbours(text, tokens, index) {
  const touching = (a, b) => a && b && /^[ \t]+$/.test(text.slice(a.end, b.start));
  const prev = tokens[index - 1];
  const next = tokens[index + 1];
  return {
    prev: touching(prev, tokens[index]) ? prev.lower : undefined,
    next: touching(tokens[index], next) ? next.lower : undefined
  };
}

export class InferenceEngine {
  constructor(modelLoader) {
    this.modelLoader = modelLoader;
    this.spellCorrector = new SpellCorrector();
  }

  /**
   * Analyzes text for grammar and spelling issues using the on-device classifier and rules.
   * @param {string} text - Input text from editable field
   * @param {'en' | 'it' | 'sl'} lang - Target language
   * @returns {Promise<Array<{ start: number, end: number, original: string, replacement: string, message: string, ruleId: string }>>}
   */
  /**
   * Mixed-language fields: check each sentence in its own language, so English spelling never
   * "corrects" Slovenian or Italian words. Sentences too short to classify take a neighbour's language.
   * Returns null when the whole text is one language (the caller then analyzes it in one pass).
   */
  async analyzeBySentence(text, languageDetector, fallbackLang) {
    const segments = [...text.matchAll(/[^.!?\n]+[.!?\n]*|[.!?\n]+/g)].map((match) => {
      const detection = languageDetector.detect(match[0], '');
      return {
        start: match.index,
        end: match.index + match[0].length,
        lang: detection.language && detection.confidence >= 0.6 ? detection.language : null
      };
    });
    for (let i = 0; i < segments.length; i += 1) {
      segments[i].lang ||= segments[i - 1]?.lang || segments.slice(i + 1).find((seg) => seg.lang)?.lang || fallbackLang;
    }
    const chunks = [];
    for (const seg of segments) {
      const last = chunks[chunks.length - 1];
      if (last && last.lang === seg.lang) last.end = seg.end;
      else chunks.push({ ...seg });
    }
    if (chunks.length < 2) return null;

    const suggestions = [];
    const charsByLang = {};
    for (const chunk of chunks) {
      charsByLang[chunk.lang] = (charsByLang[chunk.lang] || 0) + chunk.end - chunk.start;
      const found = await this.analyze(text.slice(chunk.start, chunk.end), chunk.lang);
      for (const item of found) {
        suggestions.push({ ...item, start: item.start + chunk.start, end: item.end + chunk.start });
      }
    }
    const language = Object.entries(charsByLang).sort((a, b) => b[1] - a[1])[0][0];
    return { suggestions, language };
  }

  async analyze(text, lang) {
    if (!text || text.trim().length === 0) {
      return [];
    }

    // Load on-device classifier & 35k-word dictionary in parallel
    await Promise.all([
      this.modelLoader.loadModel(lang).catch(() => {}),
      this.spellCorrector.loadDictionary(lang).catch(() => {}),
      this.spellCorrector.loadContext(lang).catch(() => {})
    ]);

    const session = this.modelLoader.getModel(lang);
    if (session?.corrections) {
      this.spellCorrector.registerCorrections(lang, session.corrections);
    }
    if (lang === 'en') {
      this.spellCorrector.registerCorrections('en', COMMON_EN_MISSPELLINGS);
    }

    const suggestions = [];
    const detectedRanges = new Set();

    // 1. TOKEN CLASSIFIER & HIGH-FREQUENCY SPELL PASS
    if (session) {
      const tokens = session.tokenize(text);
      for (const [index, tok] of tokens.entries()) {
        const pred = session.forwardToken(tok.id);
        let replacement = session.corrections ? session.corrections[tok.lower] : null;

        if (!replacement && lang === 'en') {
          replacement = COMMON_EN_MISSPELLINGS[tok.lower];
        }
        if (!replacement) {
          replacement = this.spellCorrector.getDirectCorrection(tok.token, lang);
        }
        if (replacement && normalizeApostrophes(replacement).toLowerCase() === tok.lower) {
          replacement = null;
        }

        // Always honor explicit correction tables (independent of classifier label)
        if (replacement) {
          const rangeKey = `${tok.start}-${tok.end}`;
          if (!detectedRanges.has(rangeKey)) {
            detectedRanges.add(rangeKey);

            // Preserve title case or uppercase
            let adjusted = replacement;
            if (tok.token.length > 0 && tok.token[0] === tok.token[0].toUpperCase() && tok.token.slice(1) === tok.token.slice(1).toLowerCase()) {
              adjusted = replacement[0].toUpperCase() + replacement.slice(1);
            } else if (tok.token.length > 1 && tok.token === tok.token.toUpperCase()) {
              adjusted = replacement.toUpperCase();
            }

            // Plain spelling needs no message: the popover already shows "original → fix".
            let message = '';
            if (pred.classLabel === 'GRAMMAR') {
              message = 'Word form';
            } else if (pred.classLabel === 'PREP') {
              message = 'Preposition';
            }

            suggestions.push({
              start: tok.start,
              end: tok.end,
              original: tok.token,
              replacement: adjusted,
              message,
              ruleId: `token_${(pred.classLabel || 'SPELL').toLowerCase()}`
            });
          }
        } else {
          // Dictionary candidate generation for arbitrary unknown misspelled words
          const dictSuggestion = looksLikeNameOrTerm(text, tok)
            ? null
            : this.spellCorrector.suggest(tok.token, lang, neighbours(text, tokens, index));
          if (dictSuggestion) {
            const rangeKey = `${tok.start}-${tok.end}`;
            if (!detectedRanges.has(rangeKey)) {
              detectedRanges.add(rangeKey);
              suggestions.push({
                start: tok.start,
                end: tok.end,
                original: tok.token,
                replacement: dictSuggestion,
                message: '',
                ruleId: 'dict_spell'
              });
            }
          }
        }
      }
    } else {
      // Fallback regex word matching when classifier session is initializing
      const words = [...text.matchAll(/[\p{L}]+(?:['’][\p{L}]+)*/gu)].map((m) => ({
        token: m[0],
        lower: normalizeApostrophes(m[0]).toLowerCase(),
        start: m.index,
        end: m.index + m[0].length
      }));
      for (const [index, wordToken] of words.entries()) {
        const wm = { 0: wordToken.token, index: wordToken.start };
        const word = wm[0];
        const wLower = word.toLowerCase();
        let rep = (lang === 'en' ? COMMON_EN_MISSPELLINGS[wLower] : null) ||
          (looksLikeNameOrTerm(text, wordToken) ? null : this.spellCorrector.suggest(word, lang, neighbours(text, words, index)));
        if (rep) {
          const rangeKey = `${wm.index}-${wm.index + word.length}`;
          if (!detectedRanges.has(rangeKey)) {
            detectedRanges.add(rangeKey);
            suggestions.push({
              start: wm.index,
              end: wm.index + word.length,
              original: word,
              replacement: rep,
              message: '',
              ruleId: 'fallback_spell'
            });
          }
        }
      }
    }

    // 2. STRUCTURAL SYNTAX & CONTEXT RULES
    switch (lang) {
      case 'en':
        this.runEnglishRules(text, suggestions, detectedRanges);
        break;
      case 'it':
        this.runItalianRules(text, suggestions, detectedRanges);
        break;
      case 'sl':
        this.runSlovenianRules(text, suggestions, detectedRanges);
        break;
      default:
        this.runEnglishRules(text, suggestions, detectedRanges);
    }

    // Sort by character start offset ascending
    return suggestions.sort((a, b) => a.start - b.start);
  }

  /**
   * English contextual syntax rules
   */
  runEnglishRules(text, suggestions, detectedRanges) {
    // 1. Article mismatch by VOWEL SOUND: "a apple" -> "an apple", "a honest" -> "an honest"
    const aAnRegex = /\b(a|an)\s+([a-zA-Z]+)\b/gi;
    let match;
    while ((match = aAnRegex.exec(text)) !== null) {
      const rangeKey = `${match.index}-${match.index + match[0].length}`;
      if (detectedRanges.has(rangeKey)) continue;

      const article = match[1].toLowerCase();
      const nextWord = match[2];
      const startsWithVowelSound = englishTakesAn(nextWord);

      if (article === 'a' && startsWithVowelSound) {
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `an ${match[2]}`,
          message: `Use 'an' before a vowel sound.`,
          ruleId: 'en_article_vowel'
        });
        detectedRanges.add(rangeKey);
      } else if (article === 'an' && !startsWithVowelSound) {
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `a ${match[2]}`,
          message: `Use 'a' before a consonant sound.`,
          ruleId: 'en_article_consonant'
        });
        detectedRanges.add(rangeKey);
      }
    }

    // 2. Linking verb + adverb error ("is beautifully" -> "is beautiful")
    const linkingVerbAdverbRegex = /\b(is|am|are|was|were|be|been|seems|feels|looks)\s+([a-zA-Z]+ly)\b/gi;
    let lvMatch;
    while ((lvMatch = linkingVerbAdverbRegex.exec(text)) !== null) {
      const verb = lvMatch[1];
      const adverb = lvMatch[2];
      let adj = null;
      if (adverb.toLowerCase().endsWith('fully')) {
        adj = adverb.slice(0, -2);
      } else if (adverb.toLowerCase().endsWith('ly')) {
        const candidate = adverb.slice(0, -2);
        if (this.spellCorrector.isKnown(candidate, 'en')) {
          adj = candidate;
        }
      }
      if (adj) {
        const rangeKey = `${lvMatch.index}-${lvMatch.index + lvMatch[0].length}`;
        if (!detectedRanges.has(rangeKey)) {
          detectedRanges.add(rangeKey);
          suggestions.push({
            start: lvMatch.index,
            end: lvMatch.index + lvMatch[0].length,
            original: lvMatch[0],
            replacement: `${verb} ${adj}`,
            message: `Use '${adj}' after '${verb}'.`,
            ruleId: 'en_predicate_adjective'
          });
        }
      }
    }

    // 3. Syntactic patterns (exact set documented in README / USERGUIDE)
    const patterns = [
      {
        regex: /\b(their)\s+(is|are|was|were|will|would|can|could|should|might)\b/gi,
        replace: (m, p1, p2) => `there ${p2}`,
        msg: "Did you mean 'there'?",
        ruleId: 'en_their_there'
      },
      {
        regex: /\b(there)\s+(own|house|car|dog|cat|friend|friends|parents|mother|father|family|idea|opinion)\b/gi,
        replace: (m, p1, p2) => `their ${p2}`,
        msg: "Did you mean 'their'?",
        ruleId: 'en_there_their'
      },
      {
        regex: /\b(its)\s+(a|an|the|very|not|so|just|been|going|getting|clear|nice|good|bad|important|time|only|also|mine|yours)\b/gi,
        replace: (m, p1, p2) => `it's ${p2}`,
        msg: "Did you mean 'it's' (it is)?",
        ruleId: 'en_its_its'
      },
      {
        regex: /\b(it's)\s+(own|name|place|way|value|purpose)\b/gi,
        replace: (m, p1, p2) => `its ${p2}`,
        msg: "Did you mean 'its'?",
        ruleId: 'en_its_possessive'
      },
      {
        regex: /\b(could|should|would)\s+of\b/gi,
        replace: (m, p1) => `${p1} have`,
        msg: "Use 'have' after could, should or would.",
        ruleId: 'en_modal_of'
      },
      {
        regex: /\b(he|she|it)\s+(don't|dont)\b/gi,
        replace: (m, p1) => `${p1} doesn't`,
        msg: "Use 'doesn't' with he, she or it.",
        ruleId: 'en_sva_doesnt'
      },
      {
        regex: /\b(they|we|you)\s+(doesn't|doesnt)\b/gi,
        replace: (m, p1) => `${p1} don't`,
        msg: "Use 'don't' with I, you, we or they.",
        ruleId: 'en_sva_dont'
      },
      {
        regex: /\b(I|you|we|they)\s+has\b/g,
        replace: (m, p1) => `${p1} have`,
        msg: "Use 'have' with I, you, we or they.",
        ruleId: 'en_sva_have'
      },
      {
        // Narrow: avoid auxiliaries like "should he have done"
        regex: /\b(he|she|it)\s+have\s+(a|an|the|no|some|many|much)\b/gi,
        replace: (m, p1, p2) => `${p1} has ${p2}`,
        msg: "Use 'has' with he, she or it.",
        ruleId: 'en_sva_has'
      },
      {
        regex: /\b([a-zA-Z]+)\s+\1\b/gi,
        replace: (m, p1) => p1,
        msg: "Repeated word",
        ruleId: 'en_repeated_word'
      }
    ];

    for (const pat of patterns) {
      let m;
      const re = new RegExp(pat.regex);
      while ((m = re.exec(text)) !== null) {
        const rangeKey = `${m.index}-${m.index + m[0].length}`;
        if (!detectedRanges.has(rangeKey)) {
          suggestions.push({
            start: m.index,
            end: m.index + m[0].length,
            original: m[0],
            replacement: pat.replace(m, m[1], m[2]),
            message: pat.msg,
            ruleId: pat.ruleId || 'en_context_rule'
          });
          detectedRanges.add(rangeKey);
        }
      }
    }
  }

  /**
   * Italian contextual syntax rules
   */
  runItalianRules(text, suggestions, detectedRanges) {
    const rules = [
      {
        regex: /\b(perche|poiche|affinche|benche)\b/gi,
        replace: (m, p1) => p1.toLowerCase() === 'perche' ? 'perché' : `${p1.slice(0, -1)}é`,
        msg: "Si scrive con l'accento acuto (perché).",
        ruleId: 'it_accent_compound'
      },
      {
        regex: /\b(e)\s+(stato|stata|stati|state|vero|bello|chiaro|possibile)\b/gi,
        replace: (m, p1, p2) => `è ${p2}`,
        msg: "Il verbo si scrive 'è'.",
        ruleId: 'it_verb_essere'
      },
      {
        regex: /\bqual['’]è\b/gi,
        replace: () => 'qual è',
        msg: "Si scrive 'qual è', senza apostrofo.",
        ruleId: 'it_quale'
      },
      {
        regex: /\bun\s+(amica|ora|anima|idea|emozione|illusione)\b/gi,
        replace: (m, p1) => `un'${p1}`,
        msg: "Davanti a vocale si scrive un' (con apostrofo).",
        ruleId: 'it_elision_fem'
      },
      {
        regex: /\b(un['’])(amico|uomo|albero|ufficio)\b/gi,
        replace: (m, p1, p2) => `un ${p2}`,
        msg: "Al maschile 'un' va senza apostrofo.",
        ruleId: 'it_elision_masc'
      },
      {
        regex: /\b(d[aà] accordo)\b/gi,
        replace: () => "d'accordo",
        msg: "Si scrive 'd'accordo'.",
        ruleId: 'it_daccordo'
      }
    ];

    for (const rule of rules) {
      let m;
      const re = new RegExp(rule.regex);
      while ((m = re.exec(text)) !== null) {
        const rangeKey = `${m.index}-${m.index + m[0].length}`;
        if (!detectedRanges.has(rangeKey)) {
          suggestions.push({
            start: m.index,
            end: m.index + m[0].length,
            original: m[0],
            replacement: rule.replace(m, m[1], m[2]),
            message: rule.msg,
            ruleId: rule.ruleId
          });
          detectedRanges.add(rangeKey);
        }
      }
    }
  }

  /**
   * Slovenian contextual syntax rules
   */
  runSlovenianRules(text, suggestions, detectedRanges) {
    // 1. Preposition rule "s / z":
    // "s" before unvoiced consonants: c, č, f, h, k, p, s, š, t ("Ta Suhi Škafec Pušča")
    // "z" elsewhere.
    const unvoicedConsonants = /^[cčfhkpsšt]/i;
    const sZRegex = /\b([szSZ])\s+([a-zA-ZčšžČŠŽ]+)\b/gu;
    let match;

    while ((match = sZRegex.exec(text)) !== null) {
      const prep = match[1];
      const nextWord = match[2];
      const isUpper = prep === prep.toUpperCase();
      const requiresS = unvoicedConsonants.test(nextWord);

      if (requiresS && prep.toLowerCase() === 'z') {
        const rangeKey = `${match.index}-${match.index + match[0].length}`;
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `${isUpper ? 'S' : 's'} ${nextWord}`,
          message: `Pred c, č, f, h, k, p, s, š, t se piše 's'.`,
          ruleId: 'sl_preposition_sz'
        });
        detectedRanges.add(rangeKey);
      } else if (!requiresS && prep.toLowerCase() === 's') {
        const rangeKey = `${match.index}-${match.index + match[0].length}`;
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `${isUpper ? 'Z' : 'z'} ${nextWord}`,
          message: `Drugod se piše 'z'.`,
          ruleId: 'sl_preposition_sz'
        });
        detectedRanges.add(rangeKey);
      }
    }

    // 2. Preposition rule "k / h":
    // "h" before k, g; "k" elsewhere.
    const kHRegex = /\b([khKH])\s+([a-zA-ZčšžČŠŽ]+)\b/gu;
    while ((match = kHRegex.exec(text)) !== null) {
      const prep = match[1];
      const nextWord = match[2];
      const isUpper = prep === prep.toUpperCase();
      const requiresH = /^[kgKG]/.test(nextWord);

      if (requiresH && prep.toLowerCase() === 'k') {
        const rangeKey = `${match.index}-${match.index + match[0].length}`;
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `${isUpper ? 'H' : 'h'} ${nextWord}`,
          message: `Pred k in g se piše 'h'.`,
          ruleId: 'sl_preposition_kh'
        });
        detectedRanges.add(rangeKey);
      } else if (!requiresH && prep.toLowerCase() === 'h') {
        const rangeKey = `${match.index}-${match.index + match[0].length}`;
        suggestions.push({
          start: match.index,
          end: match.index + match[0].length,
          original: match[0],
          replacement: `${isUpper ? 'K' : 'k'} ${nextWord}`,
          message: `Drugod se piše 'k'.`,
          ruleId: 'sl_preposition_kh'
        });
        detectedRanges.add(rangeKey);
      }
    }

    // 3. Comma before conjunctions: "ki, ko, ker, da, če"
    const conjunctionRegex = /([a-zA-ZčšžČŠŽ0-9])\s+(ki|ko|ker|da|če)\b/gu;
    while ((match = conjunctionRegex.exec(text)) !== null) {
      const conj = match[2];
      // Start after the previous word so this never overlaps a fix on that word (k kmetu → h kmetu).
      const start = match.index + match[1].length;
      const end = match.index + match[0].length;
      const rangeKey = `${start}-${end}`;
      if (!detectedRanges.has(rangeKey)) {
        suggestions.push({
          start,
          end,
          original: text.slice(start, end),
          replacement: `, ${conj}`,
          message: `Pred veznikom '${conj}' stoji vejica.`,
          ruleId: 'sl_comma_conjunction'
        });
        detectedRanges.add(rangeKey);
      }
    }
  }
}
