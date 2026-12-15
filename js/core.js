/**
 * Ghost Light core: pure functions with no DOM access.
 * Script parsing, word normalization and fuzzy cue/accuracy matching.
 * Loaded in the browser as a classic script (functions become globals)
 * and in Node via require() for the tests in /tests.
 */
/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

/** Speech recognizers often write numbers as digits; scripts spell them out. */
const NUMS = {
  0: 'zero',
  1: 'one',
  2: 'two',
  3: 'three',
  4: 'four',
  5: 'five',
  6: 'six',
  7: 'seven',
  8: 'eight',
  9: 'nine',
  10: 'ten',
  11: 'eleven',
  12: 'twelve',
  13: 'thirteen',
  14: 'fourteen',
  15: 'fifteen',
  16: 'sixteen',
  17: 'seventeen',
  18: 'eighteen',
  19: 'nineteen',
  20: 'twenty',
  ok: 'okay',
};
/** Lowercases a token and strips punctuation so "Clock," and "clock" compare equal. */
function normWord(w) {
  w = String(w)
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9']/g, '')
    .replace(/^'+|'+$/g, '');
  return NUMS[w] || w;
}
/** Splits text into normalized words. Dashes and slashes count as spaces. */
function words(t) {
  return String(t || '')
    .replace(/[–—\/]/g, ' ')
    .split(/\s+/)
    .map(normWord)
    .filter(Boolean);
}
/** Removes (parentheticals) and [brackets]: stage business that isn't spoken. */
function spokenText(t) {
  return String(t || '')
    .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/* ------------------------------------------------------------------ */
/* Fuzzy matching                                                      */
/* ------------------------------------------------------------------ */

/** Levenshtein edit distance, keeping only one DP row in memory. */
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length,
    n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
/**
 * Similarity between two words, 0..1. Plurals and dropped apostrophes
 * count as near-matches ("clocks"/"clock", "dont"/"don't").
 */
function sim(a, b) {
  if (a === b) return 1;
  if (a.replace(/s$/, '') === b.replace(/s$/, '')) return 0.95;
  if (a.replace(/'/g, '') === b.replace(/'/g, '')) return 0.95;
  return 1 - lev(a, b) / Math.max(a.length, b.length);
}
/**
 * How similar a heard word must be to count as a match. Short words must be
 * (almost) exact, or "the"/"she" would match; longer words tolerate
 * recognition slips like "Darling"/"darlin".
 */
function thr(w) {
  return w.length <= 3 ? 0.95 : 0.72;
}
/**
 * Longest common subsequence between the expected words and the heard words,
 * using fuzzy equality. Returns how many expected words were matched and
 * which ones (for underlining missed words), so skipped or added words don't
 * break the alignment.
 */
function lcsMatch(exp, heard) {
  const m = exp.length,
    n = heard.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        sim(exp[i - 1], heard[j - 1]) >= thr(exp[i - 1])
          ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  const hit = new Set();
  let i = m,
    j = n;
  while (i > 0 && j > 0) {
    if (sim(exp[i - 1], heard[j - 1]) >= thr(exp[i - 1]) && dp[i][j] === dp[i - 1][j - 1] + 1) {
      hit.add(i - 1);
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
    else j--;
  }
  return { count: dp[m][n], hit };
}
/**
 * True when the cue (the last 1-3 words of the actor's line) appears at the
 * end of what was heard. It looks only at the last few heard words, so saying
 * the cue word early in the line doesn't count, and it allows one extra word
 * inside the cue for filler the recognizer inserts.
 */
function cueMatched(heard, cue) {
  if (!cue.length || !heard.length) return false;
  const lo = Math.max(0, heard.length - 4);
  for (let j = heard.length - 1; j >= lo; j--) {
    let k = cue.length - 1,
      p = j,
      skips = 0;
    while (k >= 0 && p >= 0) {
      if (sim(heard[p], cue[k]) >= thr(cue[k])) {
        k--;
        p--;
      } else {
        if (k === cue.length - 1) break;
        skips++;
        if (skips > 1) break;
        p--;
      }
    }
    if (k < 0) return true;
  }
  return false;
}
/**
 * Share of the line that must be heard before a cue match counts. This stops a
 * long line from ending early when its cue word happens to come up mid-line.
 */
function minCoverage(n) {
  return n <= 3 ? 0 : n <= 8 ? 0.34 : 0.5;
}
/** Word accuracy for one delivered line: matched expected words / total expected words. */
function lineScore(expText, heardText) {
  const exp = words(spokenText(expText)),
    heard = words(heardText);
  if (!exp.length) return { acc: 1, hit: new Set(), exp };
  const r = lcsMatch(exp, heard);
  return { acc: r.count / exp.length, hit: r.hit, exp };
}

/* ------------------------------------------------------------------ */
/* Script parsing                                                      */
/* ------------------------------------------------------------------ */

/** Lines that start a new act or scene (stage plays and screenplays). */
const HEADING =
  /^((ACT|SCENE)\s+[\w\-]+\b.{0,50}|(INT|EXT|INT\/EXT|I\/E)[.\s].{0,70}|(PROLOGUE|EPILOGUE|INTERMISSION)\b.{0,40})$/i;
const NOT_NAMES =
  /^(note|notes|setting|time|place|characters?|cast|scene|act|title|by|written by|at rise|location)$/i;
function cleanName(n) {
  return n.replace(/\s+/g, ' ').trim().toUpperCase();
}
/**
 * Returns the character name if a line is a screenplay-style cue (a name in
 * capitals on its own line, optionally with (CONT'D) or (V.O.)), else null.
 */
function capsName(s) {
  let n = s
    .replace(/\s*\((CONT'?D|CONT’D|CONTD|V\.?O\.?|O\.?S\.?|O\.?C\.?|CONTINUING)\)\s*$/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
  if (!n || n.length > 28) return null;
  if (!/[A-Z]/.test(n) || n !== n.toUpperCase()) return null;
  if (!/^[A-Z][A-Z0-9 .'’\-&]*$/.test(n)) return null;
  if (/[.!?]$/.test(n) && !/^(MR|MRS|MS|DR|ST)\.$/.test(n.split(' ').pop())) return null;
  if (n.split(/\s+/).length > 4) return null;
  return cleanName(n);
}
/**
 * Turns raw script text into items: { type: 'line', char, text, scene },
 * { type: 'dir', text } or { type: 'scene', text }.
 *
 * Supported layouts:
 *   NORA: Line text            (colon format)
 *   NORA. Line text            (acting-edition format)
 *   NORA                       (screenplay format: name alone in capitals,
 *   Line text                   dialogue below until a blank line)
 * Lines like "SANDRA & MAX: ..." are shared and count for each character.
 * Directions are (parenthesized) lines or any line outside a speech.
 */
function parseScript(raw) {
  const src = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const items = [];
  let scene = null;
  let cur = null;
  for (const line of src) {
    const s = line.replace(/\t/g, ' ').trim();
    if (!s) {
      cur = null;
      continue;
    }
    if (/^\d{1,3}\.?$/.test(s)) continue; // page numbers
    if (HEADING.test(s) && s.length < 80 && !/^(ACT|SCENE)\s+\w+\s*:/i.test(s)) {
      cur = null;
      scene = s;
      items.push({ type: 'scene', text: s });
      continue;
    }
    let m = s.match(/^([A-Za-z][A-Za-z0-9 .'’\-&]{0,27}?)\s*(\([^)]*\))?\s*:\s*(.*)$/);
    if (
      m &&
      m[1].trim().split(/\s+/).length <= 4 &&
      !NOT_NAMES.test(m[1].trim()) &&
      !/^\d/.test(m[3])
    ) {
      cur = {
        type: 'line',
        char: cleanName(m[1]),
        text: (m[2] ? m[2] + ' ' : '') + m[3].trim(),
        scene,
        caps: false,
      };
      items.push(cur);
      continue;
    }
    m = s.match(/^([A-Z][A-Z0-9 '’\-&]{0,27}?)\.\s+(.+)$/);
    if (m && capsName(m[1]) && m[1].length > 1) {
      cur = { type: 'line', char: cleanName(m[1]), text: m[2].trim(), scene, caps: false };
      items.push(cur);
      continue;
    }
    if (/^[\(\[].*[\)\]]$/.test(s)) {
      if (cur && cur.caps) {
        cur.text += (cur.text ? ' ' : '') + s;
      } else {
        cur = null;
        items.push({ type: 'dir', text: s.replace(/^[\(\[]\s*|\s*[\)\]]$/g, '') });
      }
      continue;
    }
    const cn = capsName(s);
    if (cn && (!cur || cur.caps)) {
      cur = { type: 'line', char: cn, text: '', scene, caps: true };
      items.push(cur);
      continue;
    }
    if (cur) {
      cur.text += (cur.text ? ' ' : '') + s;
      continue;
    }
    items.push({ type: 'dir', text: s });
  }
  // A capitals "name" with no dialogue after it was really a direction (e.g. BLACKOUT).
  const out = [];
  for (const it of items) {
    if (it.type === 'line' && !it.text.trim()) {
      out.push({ type: 'dir', text: it.char });
      continue;
    }
    if (it.type === 'line') delete it.caps;
    out.push(it);
  }
  const chars = {};
  out.forEach((it) => {
    if (it.type === 'line')
      it.char.split(/\s*&\s*/).forEach((c) => {
        chars[c] = (chars[c] || 0) + 1;
      });
  });
  const scenes = [];
  out.forEach((it, i) => {
    if (it.type === 'scene') scenes.push({ i, text: it.text });
  });
  return { items: out, chars, scenes };
}
/** First-letter prompt: "Wait. You came back?" becomes "W. Y c b?". */
function letters(t) {
  return String(t)
    .split(/(\s+)/)
    .map((tok) => {
      if (/^\s+$/.test(tok) || /^[\(\[]/.test(tok)) return tok;
      return tok.replace(/^([^A-Za-z0-9]*)([A-Za-z0-9])[A-Za-z0-9'’\-]*(.*)$/, '$1$2$3');
    })
    .join('');
}

if (typeof module !== 'undefined') {
  module.exports = {
    parseScript,
    words,
    normWord,
    spokenText,
    sim,
    lev,
    lcsMatch,
    cueMatched,
    minCoverage,
    lineScore,
    letters,
    capsName,
  };
}
