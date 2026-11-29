/**
 * background/cloud-checker.js
 * Grammar and spelling through the DeepSeek API (OpenAI-compatible). Used when the user has saved an
 * API key in Settings; any failure falls back to the local checker in the service worker.
 */

const ENDPOINT = 'https://api.deepseek.com/chat/completions';
export const DEFAULT_MODEL = 'deepseek-flash';
const LANGUAGE_NAMES = { en: 'English', it: 'Italian', sl: 'Slovenian' };

const PROMPT = `You are a careful proofreader. The text may be English, Italian, Slovenian, or a mix of them.
Find real spelling and grammar mistakes, including misspellings that need context ("four hunder metters" -> "four hundred meters"), wrong word forms, agreement, articles, and missing accents or diacritics.
Do not touch correct text, names, brands, code, URLs, slang that is clearly intended, or style choices. Do not rewrite sentences.
Reply with JSON only:
{"language":"en|it|sl|other","issues":[{"original":"...","replacement":"...","message":"..."}]}
- "original": copied exactly from the input, as short as possible (usually one to three words).
- "replacement": the corrected text for exactly that span.
- "message": a very short reason in the text's language, or "" for a plain typo.
Return {"language":"...","issues":[]} when the text has no mistakes.`;

// Per-sentence cache: an edit re-sends only the sentences that changed (faster, cheaper).
const cache = new Map(); // model + language + sentence -> { language, suggestions (sentence-relative) }
const CACHE_SIZE = 500;
const GROUP_CHARS = 1500; // adjacent changed sentences share one request up to this size

/**
 * @param {string} text
 * @param {{ apiKey: string, model?: string, language?: string, timeoutMs?: number, noCache?: boolean }} options
 * @returns {Promise<{ language: string, suggestions: Array }>}
 */
export async function cloudCheck(text, options, fetchImpl = fetch) {
  const { apiKey, model = DEFAULT_MODEL, language, noCache = false } = options;
  if (!apiKey) throw new Error('No DeepSeek API key');
  const sentences = splitSentences(text);
  const keyOf = (sentence) => model + '\u0000' + (language || '') + '\u0000' + sentence.text;

  // Group runs of adjacent uncached sentences; each group is one request, all groups in parallel.
  const groups = [];
  sentences.forEach((sentence, index) => {
    if (!noCache && cache.has(keyOf(sentence))) return;
    const last = groups[groups.length - 1];
    if (last && last.lastIndex === index - 1 && sentence.end - last.start <= GROUP_CHARS) {
      last.items.push(sentence);
      last.end = sentence.end;
      last.lastIndex = index;
    } else {
      groups.push({ start: sentence.start, end: sentence.end, lastIndex: index, items: [sentence] });
    }
  });

  await Promise.all(groups.map(async (group) => {
    const groupText = text.slice(group.start, group.end);
    const result = await requestIssues(groupText, options, fetchImpl);
    for (const sentence of group.items) {
      const offset = sentence.start - group.start;
      const own = result.suggestions
        .filter((s) => s.start >= offset && s.end <= offset + sentence.text.length)
        .map((s) => ({ ...s, start: s.start - offset, end: s.end - offset }));
      cache.set(keyOf(sentence), { language: result.language, suggestions: own });
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    }
  }));

  const counts = {};
  const suggestions = [];
  for (const sentence of sentences) {
    const hit = cache.get(keyOf(sentence));
    if (!hit) continue;
    counts[hit.language] = (counts[hit.language] || 0) + sentence.text.length;
    for (const s of hit.suggestions) suggestions.push({ ...s, start: s.start + sentence.start, end: s.end + sentence.start });
  }
  const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  return { language: top || language || 'en', suggestions };
}

/** Split into sentences (after . ! ? followed by space/end, or at a line break), keeping exact offsets. */
export function splitSentences(text) {
  const out = [];
  const push = (start, end) => {
    if (text.slice(start, end).trim()) out.push({ start, end, text: text.slice(start, end) });
  };
  const boundary = /[.!?]+["'\u201d\u2019)\]]*(?=\s|$)|\n/g;
  let start = 0;
  let match;
  while ((match = boundary.exec(text))) {
    const end = match.index + match[0].length;
    push(start, end);
    start = end;
  }
  push(start, text.length);
  return out;
}

async function requestIssues(text, { apiKey, model = DEFAULT_MODEL, language, timeoutMs = 12000 }, fetchImpl) {
  const hint = LANGUAGE_NAMES[language] ? `The user writes in ${LANGUAGE_NAMES[language]}.\n\n` : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: hint + text }
        ],
        response_format: { type: 'json_object' },
        thinking: { type: 'disabled' }, // speed over depth: this runs on every pause in typing
        max_tokens: 800,
        temperature: 0,
        stream: false
      })
    });
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.json())?.error?.message || ''; } catch { /* body not JSON */ }
      throw new Error(`DeepSeek ${response.status}${detail ? ': ' + detail : ''}`);
    }
    const data = await response.json();
    const parsed = JSON.parse(data?.choices?.[0]?.message?.content || '{}');
    return {
      language: ['en', 'it', 'sl'].includes(parsed.language) ? parsed.language : (language || 'en'),
      suggestions: locateIssues(text, parsed.issues)
    };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('DeepSeek timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn model issues into exact ranges in the text. Issues are searched in order, so a repeated word
 * maps to its next occurrence; anything not found verbatim, unchanged or overlapping is dropped.
 */
export function locateIssues(text, issues) {
  const out = [];
  let from = 0;
  for (const issue of Array.isArray(issues) ? issues : []) {
    const original = typeof issue?.original === 'string' ? issue.original : '';
    const replacement = typeof issue?.replacement === 'string' ? issue.replacement : null;
    if (!original.trim() || replacement === null || original === replacement) continue;
    let at = text.indexOf(original, from);
    if (at < 0) at = text.indexOf(original);
    if (at < 0) continue;
    const end = at + original.length;
    if (out.some((s) => at < s.end && end > s.start)) continue;
    out.push({
      start: at,
      end,
      original,
      replacement,
      message: typeof issue.message === 'string' ? issue.message.slice(0, 200) : '',
      ruleId: 'cloud'
    });
    from = end;
  }
  return out.sort((a, b) => a.start - b.start);
}
