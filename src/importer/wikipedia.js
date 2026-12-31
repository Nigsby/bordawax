/**
 * @fileoverview Wikipedia album parser: track listings, writers, personnel, cover
 * image and release year. First ported from the retired Python importer, whose rules
 * were tuned while building data/tracks/ for the original albums (they skip
 * bonus/deluxe/reissue/live track lists, expand surname-only writer credits, and split
 * personnel into musicians and production). Keep behaviour changes deliberate, and
 * check them against the saved pages in tests/importer.test.js.
 */

import { joinUnique, lstrip, pyInt, pyLen, re, reSplitOnce, splitOnce, splitlines, strip, words } from "./py.js";

export const UA = { "User-Agent": "bordawax-import/1.0 (https://bordawax.com)" };

/** Network and timing hooks (replaced in tests). */
export const io = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A failure worth retrying later (network trouble, rate limits, Wikipedia API errors). */
export class TransientError extends Error {
  constructor(message) {
    super(message);
    this.name = "TransientError";
    this.transient = true;
  }
}

// Accents are folded ("Sinéad" and "Sinead" match), not dropped ("sinad").
export const norm = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("&", "and")
    .replace(/[^a-z0-9]/g, "");

/** Curly quotes typed on phones and Macs ("Haven’t") as Wikipedia's straight ones ("Haven't"). */
export const straightQuotes = (s) => String(s).replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

/**
 * GET with polite retries on rate limiting. Returns the body bytes.
 * @param {string} url
 * @returns {Promise<Uint8Array>}
 */
export async function get(url, timeoutMs = 30_000) {
  for (let i = 0; i < 4; i++) {
    let res;
    try {
      res = await io.fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new TransientError(`network error for ${url}: ${err?.message || err}`);
    }
    if (res.status === 429 || res.status === 503) {
      await res.body?.cancel();
      await io.sleep(5000 * (i + 1));
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      const err = res.status >= 500 ? new TransientError(`HTTP ${res.status} for ${url}`) : new Error(`HTTP ${res.status} for ${url}`);
      err.status = res.status;
      throw err;
    }
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new TransientError(`rate limited: ${url}`);
}

/** GET returning parsed JSON (an unparseable body, e.g. an error page, is transient). */
export async function getJson(url) {
  const body = new TextDecoder().decode(await get(url));
  try {
    return JSON.parse(body);
  } catch (_) {
    throw new TransientError(`invalid JSON from ${url}`);
  }
}

/** Wikipedia API call; retries transient API errors (rate limits, lag, internal errors). */
export async function api(params) {
  const url = `https://en.wikipedia.org/w/api.php?${new URLSearchParams({ ...params, format: "json" })}`;
  let code = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const data = await getJson(url);
    code = data?.error?.code || "";
    if (["ratelimited", "maxlag", "internal_api_error_DBQueryError", "readonly"].includes(code) || code.startsWith("internal_api_error")) {
      await io.sleep(5000 * (attempt + 1));
      continue;
    }
    return data;
  }
  throw new TransientError(`Wikipedia API kept failing (${code})`);
}

/** [page title, wikitext] for a page (following redirects), or [null, null]. */
export async function wikitext(title) {
  const d = await api({ action: "parse", page: title, prop: "wikitext", redirects: 1 });
  if ("error" in d) return [null, null];
  return [d.parse.title, d.parse.wikitext["*"]];
}

// ---------- wikitext cleanup ----------

export function stripBalanced(s, keep = null, o = "{{", c = "}}") {
  const out = [];
  let i = 0;
  let depth = 0;
  let start = 0;
  let tstart = 0;
  while (i < s.length) {
    if (s.startsWith(o, i)) {
      if (depth === 0) {
        out.push(s.slice(start, i));
        tstart = i;
      }
      depth += 1;
      i += o.length;
      continue;
    }
    if (s.startsWith(c, i) && depth) {
      depth -= 1;
      i += c.length;
      if (depth === 0) {
        const inner = s.slice(tstart + o.length, i - c.length);
        out.push(keep ? keep(inner) : "");
        start = i;
      }
      continue;
    }
    i += 1;
  }
  if (depth === 0) out.push(s.slice(start));
  return out.join("");
}

const KEEP_LAST = ["nowrap", "small", "nobr", "lang", "transl", "noitalic", "sic", "nobold"];
const DASHES = ["ndash", "snd", "spaced ndash", "spaced en dash", "en dash", "spnd", "–"];
// {{'}}, {{'-}}, {{' "}} etc. stand for the punctuation in their name (spacing aside).
const PUNCT = { "'": "'", "'s": "'s", "'-": "'", "-'": "'", "' \"": "'\"", "\" '": "\"'", "'\"": "'\"", "\"'": "\"'" };
const LISTS = ["flatlist", "flat list", "hlist", "plainlist", "plain list", "unbulleted list", "ubl"];

function tmplKeep(inner) {
  const [name, ...args] = splitTop(inner);
  const n = name.trim().toLowerCase();
  const pos = args.filter((a) => !a.split("|")[0].includes("="));
  // Nested templates ({{small|("Chessboxin{{' "}})}}) are rendered too.
  if (KEEP_LAST.includes(n) && pos.length) return stripBalanced(pos[pos.length - 1], tmplKeep);
  if (n === "abbr" && pos.length) return pos[0];
  if (n === "duration") {
    const kv = Object.fromEntries(args.filter((a) => a.includes("=")).map((a) => splitOnce(a, "=")));
    const m = (kv.m ?? "0").trim();
    const s = (kv.s ?? "0").trim();
    return `${pyInt(m || 0)}:${String(pyInt(s || 0)).padStart(2, "0")}`;
  }
  if (DASHES.includes(n)) return " – ";
  if (Object.hasOwn(PUNCT, name.trim())) return PUNCT[name.trim()];
  if (LISTS.includes(n)) {
    // Items are either |-separated args or "* item" bullet lines inside one arg.
    const items = [];
    for (const a of pos) {
      // Bullets may also sit on one line: {{flatlist|*Wonder *Yvonne Wright}}.
      for (let part of `\n${a}`.split(/\s\s*\*+/)) {
        part = clean(part);
        if (part) items.push(part);
      }
    }
    return items.join(", ");
  }
  return "";
}

export function splitTop(s) {
  const parts = [];
  let depth = 0;
  let cur = "";
  let i = 0;
  while (i < s.length) {
    const two = s.slice(i, i + 2);
    if (two === "{{" || two === "[[") {
      depth += 1;
      cur += two;
      i += 2;
      continue;
    }
    if (two === "}}" || two === "]]") {
      depth -= 1;
      cur += two;
      i += 2;
      continue;
    }
    if (s[i] === "|" && depth === 0) {
      parts.push(cur);
      cur = "";
      i += 1;
      continue;
    }
    cur += s[i];
    i += 1;
  }
  parts.push(cur);
  return parts;
}

export function clean(s) {
  s = s.replace(/<!--.*?-->/gs, "");
  s = s.replace(/<ref[^>]*\/>/g, "");
  s = s.replace(/<ref[^>]*>.*?<\/ref>/gs, "");
  s = stripBalanced(s, tmplKeep);
  s = s.replace(/\[\[(?:File|Image):[^\]]*\]\]/g, "");
  s = s.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, (_, label) => label);
  s = s.replace(/\[\[([^\]]*)\]\]/g, (_, link) => link);
  s = s.replace(/\[https?:\/\/\S+\s([^\]]*)\]/gu, (_, label) => label);
  s = s.replace(/<br\s*\/?>/g, ", ");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replaceAll("'''", "").replaceAll("''", "").replaceAll("&nbsp;", " ").replaceAll("&ndash;", "–").replaceAll("&mdash;", "—");
  return strip(s.replace(/\s+/g, " "), " ,;");
}

// ---------- extraction ----------

export function findTemplates(text, names) {
  const found = [];
  let i = 0;
  // An HTML comment may sit between the name and the first field ("{{Infobox album<!-- … -->").
  const pat = re(`\\{\\{\\s*(${names.join("|")})\\s*(?:<!--[\\s\\S]*?-->\\s*)*[|\\n]`, "gi");
  for (;;) {
    pat.lastIndex = i;
    const m = pat.exec(text);
    if (!m) return found;
    let depth = 0;
    let j = m.index;
    while (j < text.length) {
      if (text.startsWith("{{", j)) {
        depth += 1;
        j += 2;
        continue;
      }
      if (text.startsWith("}}", j)) {
        depth -= 1;
        j += 2;
        if (depth === 0) break;
        continue;
      }
      j += 1;
    }
    found.push(text.slice(m.index + 2, j - 2));
    i = j;
  }
}

const NAME_SUFFIXES = new Set(["jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "jnr", "snr"]);

/** Last name, ignoring suffixes: "Otis Jackson Jr." -> "Jackson". */
export function surname(name) {
  const w = words(name);
  while (w.length > 1 && NAME_SUFFIXES.has(w[w.length - 1].toLowerCase())) w.pop();
  if (!w.length) return "";
  // A capitalised particle belongs to the surname: "Simon Le Bon" -> "Le Bon", "Lana Del Rey".
  if (w.length > 2 && SURNAME_PARTICLES.has(w[w.length - 2])) return w.slice(-2).join(" ");
  return w[w.length - 1];
}

const SURNAME_PARTICLES = new Set(["Le", "La", "De", "Del", "Della", "Du", "Van", "Von", "Da", "Di", "Dos"]);

const SPLIT = re(",|\\band\\b|&|/", "g");

/** "Band (A, B, and C)": the band name and the member list. */
const BAND = /^([^(),]+?)\s*\(([^()]+)\)$/u;
const PARENS = /\s*\([^()]*\)/gu;

/**
 * The short credit for a writer field: surnames, "–"-joined for two writers.
 * "Sonic Youth (Thurston Moore, Kim Gordon, …)" credits the members; qualifiers such
 * as "(part one)" or "(credited as Richey James)" are dropped, and per-part credits
 * ("Patti Smith (part one), Van Morrison (part two)") are always ", "-joined since the
 * people didn't write together. Names in `groups` (the album artist) are kept whole.
 */
export function surnameCredit(writers, groups = []) {
  let w = strip(writers.trim(), " ,").replace(SENTENCE_END, "");
  const band = BAND.exec(w);
  if (band && re(",|\\band\\b|&").test(band[2])) w = band[2];
  const perPart = /\(parts?\b/iu.test(w);
  w = w.replace(PARENS, "");
  const names = w.split(SPLIT).map((x) => strip(x.trim(), ' "')).filter(Boolean);
  if (!names.length) return "";
  const keep = new Set(groups.filter(Boolean).map(norm));
  const sur = names.map((n) => (keep.has(norm(n)) ? n : surname(n)));
  return sur.length <= 2 && !perPart ? sur.join("–") : sur.join(", ");
}

const PRODUCTION = re(
  "[,;.]?\\s*(?:\\(\\s*)?(?:\\b(?:and\\s+|all\\s+(?:tracks|songs)\\s+(?:are\\s+|were\\s+)?|additionally\\s+)?(?:co-)?produced\\s+by\\b|\\bwith\\s+additional\\s+writers\\s+noted\\b).*$",
  "is"
);
// A full stop ending the credit, or starting a new sentence ("… Dylan. The timings are"),
// but not an abbreviation ("Jr.", "B.B.") or a short name ("Ro. Isley, …").
const SENTENCE_END = re("(?<!\\b(?:Jr|Sr|St|Dr|Mr|Mrs|Ms|Jnr|Snr|[A-Z]))\\.(?:\\s+\\p{Lu}\\p{Ll}*\\s+\\p{Ll}.*)?$", "s");
const HIDDEN = re("^(?:untitled\\s+)?hidden\\s+track$", "i");

/**
 * A writer credit without the production notes, sentences and stray full stops that
 * credit lines carry: "Bob Dylan. The timings are …" -> "Bob Dylan",
 * "Wu-Tang Clan and produced by RZA" -> "Wu-Tang Clan". Not a credit at all
 * ("Hidden track") -> "".
 */
export function writerText(s) {
  // "(All songs written) and produced by A and B": A and B are the writers.
  s = s.replace(re("^\\s*(?:written\\s+)?and\\s+(?:co-)?produced\\s+by\\s+", "i"), "");
  s = s.replace(PRODUCTION, "").replace(SENTENCE_END, "");
  // A role note after a name: "Madonna (additional lyrics)".
  s = s.replace(/\s*\((?:additional|co-?written|lyrics|music|uncredited)[^()]*\)/giu, "");
  s = strip(s.trim(), " ,;");
  return HIDDEN.test(s) ? "" : s;
}

const SPACED_HYPHEN = / - /g;

/**
 * A track title from a raw template value: nested bullet lists and <br> suite parts
 * are dropped (the main title stays), one-line hlists ({{hlist|class=…|A"|"B}})
 * become "A / B", <small> notes are removed, and quotes are trimmed.
 */
export function titleText(raw) {
  let s = String(raw ?? "");
  s = s.split(/<br\s*\/?>|\n\s*\*/u)[0];
  s = s.replace(/<small>.*?<\/small>/gsu, "");
  // Footnote markers: <sup>{{anchor|ref_A}}[[#endnote A|'''[A]''']]</sup>
  s = s.replace(/<sup\b[^>]*>.*?<\/sup>/gsu, "");
  s = stripBalanced(s, (inner) => {
    const n = splitTop(inner)[0].trim().toLowerCase();
    if (n === "small") return "";
    if (LISTS.includes(n)) {
      const items = splitTop(inner).slice(1).filter((a) => !a.split("|")[0].includes("="));
      return items.map((a) => strip(clean(a), ' "')).filter(Boolean).join(" / ");
    }
    return `{{${inner}}}`;
  });
  s = strip(clean(s), ' "');
  // Two songs in one entry ('A" (Blend) / "B'): the template's own quotes are inside.
  if (/"\s*[(/]|[)\s]\/\s*"/u.test(s)) s = s.replaceAll('"', "");
  return s.replace(SPACED_HYPHEN, " – ");
}

/** The first m:ss in a length value ("* 4:16 * 3:02" -> "4:16"). */
export function durationText(raw) {
  const s = clean(String(raw ?? ""));
  const m = /\d{1,3}:\d{2}(?::\d{2})?/u.exec(s);
  return m ? m[0] : s;
}

const EXTRA = re(
  "outtake|elektra|rhino|unreleased|alternate|single|instrumental|appendix|session|bonus|deluxe|re-?issue|edition|japan|mexic|expanded|anniversary|demo|\\blive\\b|outtake|cassette|remaster|digital|download|vinyl|dvd|b-sides|rare|disc (?:2|3|two|three)|cd ?2|cd ?3|international|us release|uk release|legacy|collector",
  "i"
);
// Extras that are never the album's own listing, even when nothing else is found.
const BONUS = /bonus|deluxe|expanded|anniversary|re-?issue|remaster|outtake|demo|\blive\b|b-sides|session|unreleased|single|disc (?:2|3|two|three)/i;
const SIDE_WORDS = /side|disc|cd|lp/i;

export function parseTracklists(text, defaultWriter, { keepExtra = false } = {}) {
  const defaultLyrics = lyricsLine(text);
  const defaultMusic = musicLine(text);
  const sec = section(text, ["Track listing", "Track listings", "Tracklist"]) || text;
  const exceptions = proseExceptions(sec);
  // pair each template with the latest subheading above it
  const items = [];
  let pos = 0;
  const heads = [...sec.matchAll(re("^=+\\s*(.+?)\\s*=+\\s*$", "gm"))].map((m) => [m.index, clean(m[1])]);
  for (const t of findTemplates(sec, ["Track listing", "Tracklisting", "Tracklist", "Track list"])) {
    const i = sec.indexOf(t, pos);
    pos = i + t.length;
    let sub = "";
    for (const [hp, h] of heads) if (hp < i) sub = h;
    items.push([sub, t]);
  }
  const tracks = [];
  let carried = "";
  let additive = false;
  let hadSide = false;
  for (const [sub, t] of items) {
    const kv = {};
    for (const a of splitTop(t).slice(1)) {
      if (a.includes("=")) {
        const [k, v] = splitOnce(a, "=");
        kv[k.trim().toLowerCase()] = v;
      }
    }
    const get = (k) => (Object.hasOwn(kv, k) ? kv[k] : "");
    const head = clean(get("headline"));
    const std = /standard|original/i.test(head) && !/bonus|deluxe|disc 2|japan/i.test(head);
    const fallback = keepExtra && !tracks.length && !BONUS.test(sub) && !BONUS.test(head);
    if (!std && !fallback && (EXTRA.test(sub) || EXTRA.test(head))) {
      if (tracks.length) break;
      continue;
    }
    const nums = Object.keys(kv)
      // Skip empty placeholders ("| title11 = " with no length) left for later editions;
      // an untitled track still has a length.
      .filter((k) => /^title\d+$/.test(k) && (clean(kv[k]) || clean(get(`length${k.slice(5)}`))))
      .map((k) => pyInt(k.slice(5)))
      .sort((a, b) => a - b);
    if (!nums.length) continue;
    if (tracks.length && !head && hadSide) break;
    hadSide = hadSide || SIDE_WORDS.test(head);
    if (tracks.length && nums[0] === 1 && !SIDE_WORDS.test(head)) break;
    if (tracks.length && nums[0] === 1 && re("side\\s*(?:one|a|1)\\b", "i").test(head)) break;
    const cut = (v) => {
      const t = writerText(clean(v).replace(re(",?\\s*(?:except|unless)\\b.*$|;.*$", "gis"), ""));
      // Cutting "…, except where noted.)" can leave "Band (A, B and C" open: close it.
      const open = (t.match(/\(/g) || []).length - (t.match(/\)/g) || []).length;
      return open > 0 ? `${t.replace(/[\s.,]+$/, "")}${")".repeat(open)}` : t;
    };
    const aw = cut(get("all_writing"));
    const al = cut(get("all_lyrics"));
    const am = cut(get("all_music"));
    carried = aw || al || carried;
    // "X, with additional writers noted": a track's writerN adds to X instead of replacing it.
    if (aw) additive = /\badditional\s+(?:writers|writing|songwriters)\b/i.test(clean(get("all_writing")));
    // An extra column of lyricists/composers is a writing credit; producers or performers are not.
    const extraCol = clean(get("extra_column"));
    const extraLyrics = /lyric/i.test(extraCol);
    const extraMusic = !extraLyrics && /music|compos|writ/i.test(extraCol);
    for (const n of nums) {
      // A track left untitled on the record (it has a length but no title) is "Untitled".
      const title = titleText(kv[`title${n}`]) || "Untitled";
      const extra = clean(get(`extra${n}`));
      // "(instrumental)" in a lyrics column means no lyricist, not a writer.
      const lyrics = (clean(get(`lyrics${n}`)) || (extraLyrics ? extra : "")).replace(/^\(?instrumental\)?$/i, "");
      const instrumental = lyrics !== (clean(get(`lyrics${n}`)) || (extraLyrics ? extra : ""));
      const music = clean(get(`music${n}`)) || (extraMusic ? extra : "");
      let lm = joinUnique([lyrics, music].filter(Boolean));
      if (lm && !lyrics && defaultLyrics) lm = joinUnique([defaultLyrics, lm]);
      if ((lyrics || instrumental) && !music && defaultMusic) lm = joinUnique([lm, defaultMusic].filter(Boolean));
      // all_music alone is only a fallback: with a lyricist it credits the band as a writer ("Bono, U2").
      const own = writerText(clean(get(`writer${n}`)));
      const writer = (own && additive && carried ? joinUnique([carried, own]) : own) || lm || (!aw && exceptions.get(norm(title))) || carried || defaultWriter || am;
      tracks.push({ number: tracks.length + 1, title, duration: durationText(get(`length${n}`)), writer, credit: surnameCredit(writer) });
    }
  }
  // Every listing looked like an extra ("North American edition", "CD and cassette track
  // listing"): the first one is then the album's own listing.
  if (!tracks.length && !keepExtra && items.length) return parseTracklists(text, defaultWriter, { keepExtra: true });
  return expandWriters(tracks);
}

/**
 * Writers named in a prose exception to the all-songs line, keyed by norm(title):
 * 'All songs written by Mark Knopfler, except "Money for Nothing", written by Knopfler
 * and Sting.' Surname-only writers are expanded later by expandWriters.
 */
export function proseExceptions(sec) {
  const found = new Map();
  const prose = sec.split(/\{\{\s*track ?list/i)[0];
  const pat = re(`except(?: for)? ((?:"[^"]+"(?:,? and |, )?)+),? (?:which (?:is|was|are|were) )?(?:co-)?(?:written|composed) by ([^.;]+)`, "gi");
  for (const m of clean(prose).matchAll(pat)) {
    const writer = writerText(m[2].trim());
    for (const [, t] of m[1].matchAll(/"([^"]+)"/g)) found.set(norm(t.replace(/,$/, "")), writer);
  }
  return found;
}

const INITIAL = /^[A-Z]\.\s/u;

/**
 * Cleans writer fields and expands surname-only writers ("Wire") to a full name seen
 * elsewhere on the page ("Nicky Wire"), then rebuilds each credit. "Band (A, B and C)"
 * writers are kept as written; `groups` (the album artist) are credited whole.
 */
export function expandWriters(tracks, people = [], groups = []) {
  const full = [];
  const names = (w) => w.replace(PARENS, "").split(SPLIT).map((x) => strip(x.trim(), ' "')).filter((x) => words(x).length > 1);
  for (const t of tracks) {
    t.writer = writerText(strip(t.writer.split(re(";|\\boriginally\\b|\\bincluding\\b|\\bincorporat"))[0], " ,"));
    const band = BAND.exec(t.writer);
    full.push(...names(band ? band[2] : t.writer));
  }
  full.push(...people.filter((p) => words(p).length > 1 && !re("\\bproduc", "i").test(p)));
  const fix = (p) => {
    if (words(p).length > 1 && !INITIAL.test(p)) return p;
    const sur = surname(p);
    const ini = INITIAL.test(p) ? p[0] : null;
    const cands = full.filter((f) => surname(f) === sur && (!ini || f[0] === ini) && !INITIAL.test(f));
    return cands.length ? cands[0] : p;
  };
  for (const t of tracks) {
    const parts = t.writer.split(SPLIT).map((p) => p.trim()).filter(Boolean);
    if (BAND.test(t.writer)) {
      t.credit = surnameCredit(t.writer, groups);
    } else if (/\(parts?\b/iu.test(t.writer)) {
      // "Smith (parts one and three), Chris Kenner (part two)": expand the names, keep the parts.
      t.writer = splitTopCommas(t.writer)
        .map((x) => x.trim().replace(/^[^(]+?(?=\s*\(|$)/u, (who) => fix(who.trim())))
        .join(", ");
      t.credit = surnameCredit(t.writer, groups);
    } else if (parts.length) {
      t.writer = joinUnique(parts.map(fix));
      t.credit = surnameCredit(t.writer, groups);
    } else {
      t.credit = "";
    }
  }
  return tracks;
}

const SKIP_HEAD = re(
  "outtake|unreleased|alternate|session|bonus|deluxe|re-?issue|edition|disc (?:2|two|3)|japan|expanded|anniversary|demo|live|outtake|cassette|remaster|digital|international|cd2|personnel",
  "i"
);

export function parseNumbered(text, defaultWriter) {
  const sec = section(text, ["Track listing", "Track listings", "Tracklist", "Songs"]);
  if (!sec) return [];
  const tracks = [];
  let skipping = false;
  // Level of the "===Edition===" subheading the tracks came under: a second subheading at
  // that level ("===Très Chic===") is another edition's listing.
  let editionLevel = 0;
  for (const line of splitlines(sec)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith("=") || s.startsWith(";") || (s.startsWith("'''") && s.endsWith("'''"))) {
      const h = clean(strip(s, "=;"));
      const level = s.startsWith("=") ? /^=+/.exec(s)[0].length : 0;
      if (tracks.length && SKIP_HEAD.test(h)) skipping = true;
      if (level && !tracks.length) editionLevel = level;
      else if (level && level === editionLevel && !SIDE_WORDS.test(h)) skipping = true;
      continue;
    }
    if (skipping || !s.startsWith("#") || s.startsWith("##") || s.startsWith("#:") || s.startsWith("#*")) continue;
    const raw = lstrip(s, "#").trim().replace(/<small>.*?<\/small>/gsu, "");
    const body = clean(raw).replace(re("\\s*\\((?:untitled\\s+)?hidden track\\)", "i"), "");
    // A hidden track sharing its index with another song: '"A" (w1) / "B" (w2) – 5:54'.
    const pair = re('^"(.+?)"\\s*\\(([^()]*)\\)\\s*/\\s*"(.+?)"\\s*\\(([^()]*)\\)\\s*[–—-]\\s*(\\d{1,2}:\\d{2})$').exec(body);
    if (pair) {
      const w = joinUnique([pair[2], pair[4]].flatMap((x) => x.split(SPLIT)).map((x) => x.trim()).filter(Boolean));
      tracks.push({ number: tracks.length + 1, title: `${pair[1]} / ${pair[3]}`, duration: pair[5], writer: w, credit: surnameCredit(w) });
      continue;
    }
    let m = re('^"(.+?)"\\s*\\((\\d{1,2}:\\d{2})\\)\\s*(?:\\(([^()]*)\\))?').exec(body);
    const m2 = m ? [m[1], m[3], m[2]] : null;
    m = m2 ? null : re('^"?(.+?)"?\\s*(?:\\(([^()]*(?:\\([^()]*\\)[^()]*)*)\\))?\\s*[–—-]\\s*(\\d{1,2}:\\d{2})').exec(body);
    let title;
    let writer;
    let dur;
    if (m2) {
      [title, writer, dur] = [m2[0], (m2[1] || "").trim(), m2[2]];
      if (writer && re("\\bfrom\\b").test(writer)) writer = "";
    } else if (m) {
      [title, writer, dur] = [strip(m[1], '"'), (m[2] || "").trim(), m[3]];
    } else {
      m = re('^"(.+?)"\\s*(?:\\((.*)\\))?\\s*$').exec(body);
      if (!m) continue;
      [title, writer, dur] = [m[1], (m[2] || "").trim(), ""];
    }
    if (writer && /\d:\d\d|feat|featuring|instrumental|reprise|version|live|remix|edit/i.test(writer)) writer = "";
    writer = writerText(writer) || defaultWriter;
    tracks.push({ number: tracks.length + 1, title: title.trim().replace(SPACED_HYPHEN, " – "), duration: dur, writer, credit: surnameCredit(writer) });
  }
  return expandWriters(tracks);
}

const ABBREV = re("\\b(Jr|Sr|St|Dr|Mr|Mrs|Ms|Jnr|Snr)\\.", "g");
const ALL_WORD = re("\\b[Aa]ll\\b");

/**
 * Matches a credit sentence ("All tracks written by ...") on wiki-cleaned lines.
 * Markup is stripped first so links like [[Madlib|Otis Jackson Jr.]] can't cut the
 * match short, and name abbreviations (Jr., St.) don't end the sentence.
 */
function creditLine(text, pattern) {
  for (const line of splitlines(text)) {
    if (!ALL_WORD.test(line)) continue;
    const cleaned = clean(line).replace(ABBREV, (_, abbr) => `${abbr}\u2024`);
    const m = pattern.exec(cleaned);
    if (m) return strip(m[1].replaceAll("\u2024", "."), " ,");
  }
  return "";
}

const MUSIC_LINE = re("[Aa]ll music (?:is |was )?(?:composed|written)(?: and arranged)? by (.+?)(?:,? (?:except|unless)|[.;]|$)");
const LYRICS_LINE = re("[Aa]ll lyrics (?:are )?written by (.+?)(?:,? (?:except|unless)|[.;]|$)");
const WRITING_LINE = re(
  "[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)(?: are)?(?: written| composed)(?: and (?:composed|written|produced|arranged))? by (.+?)(?:,? (?:except|unless)|[.;]| \\(|$)"
);
const WRITING_LINE_LOOSE = re(
  "[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)[^.]*?(?:written|composed)(?: and (?:composed|written|produced))? by (.+?)(?:,? (?:except|unless)|\\.|$)"
);
// "All songs by Billy Joel, except …": the bare form, tried last.
const WRITING_LINE_BARE = re("[Aa]ll (?:songs|tracks) by (.+?)(?:,? (?:except|unless)|[.;]| \\(|$)");

export const musicLine = (text) => creditLine(text, MUSIC_LINE);
export const lyricsLine = (text) => creditLine(text, LYRICS_LINE);
export const allWritingLine = (text) => creditLine(text, WRITING_LINE) || creditLine(text, WRITING_LINE_LOOSE) || creditLine(text, WRITING_LINE_BARE);

export function section(text, names) {
  for (const nm of names) {
    const m = re(`^(=+)\\s*${nm}\\s*\\1\\s*$`, "mi").exec(text);
    if (m) {
      const lvl = m[1].length;
      const rest = text.slice(m.index + m[0].length);
      const e = re(`^={1,${lvl}}[^=].*?={1,${lvl}}\\s*$`, "m").exec(rest);
      return e ? rest.slice(0, e.index) : rest;
    }
  }
  return "";
}

const SUBHEAD_PROD = /technical|production|additional personnel|design|artwork|packaging/i;
const ROLEY = re(
  "produc|engineer|mix|master|design|direction|artwork|photograph|lettering|styling|arrang|assist|recorded|conduct|liner|management|a&r|programm|vocals?\\b|guitars?\\b|bass\\b|drums\\b|keyboards?\\b|piano\\b|percussion\\b|strings\\b|horns\\b",
  "i"
);
const PLAYS =
  /vocal|sing|guitar|bass|drum|piano|keyboard|synth|percussion|organ|sax|trumpet|trombone|violin|viola|cello|string|horn|flute|harmonica|rap|verse|clap|tambourine|mellotron|clavinet|turntable|scratch|harp|banjo|mandolin|sitar|vibraphone|marimba|programming|sampl|beatbox|whistl|choir|chorus|instrument|bells|conga|bongo|fiddle|clarinet|oboe|accordion|ukulele|dulcimer|moog|rhodes|wurlitzer|voice|spoken|lead|backing/i;

/** Typos and notes in a roles text: "mixing {track 4)" -> "mixing (track 4)", "[uncredited on album]" -> "(uncredited)". */
function tidyRoles(roles) {
  roles = roles.replace(/\{(?=[^{}()]*\))/gu, "(").replace(/\((?=[^{}()]*\})/gu, "(").replace(/\(([^{}()]*)\}/gu, "($1)");
  // A last parenthesis the page never closes ("rhythm guitar (except on …") ends at the line end.
  let depth = 0;
  let stray = false;
  for (const ch of roles) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth ? (depth -= 1) : (stray = true);
  }
  if (depth === 1 && !stray) roles = `${roles.trimEnd()})`;
  return roles.replace(/\s*\[uncredited[^\]]*\]/giu, " (uncredited)");
}

/** "A (track 13), B (11), C" -> [["A", "(track 13)"], ["B", "(11)"], ["C", ""]], or null if it isn't a list of names. */
function peopleList(s) {
  const items = splitTopCommas(s).map((x) => /^(.+?)\s*(\([^()]*\))?$/u.exec(x.trim()));
  if (items.length < 2 || items.some((m) => !m || !/\p{L}/u.test(m[1]) || words(m[1]).length > 5 || pyLen(m[1]) > 60)) return null;
  return items.map((m) => [m[1].replace(/^and\s+/u, ""), m[2] || ""]);
}

function splitTopCommas(s) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.filter((x) => x.trim());
}

export function parsePersonnel(text) {
  const sec = section(text, ["Personnel", "Personnel and credits", "Credits and personnel", "Credits"]);
  if (!sec) return null;
  const musicians = [];
  const production = [];
  let mode = "m";
  for (const line of splitlines(sec)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith("=")) {
      mode = SUBHEAD_PROD.test(s) ? "p" : "m";
      continue;
    }
    if (/^'''.*'''$/u.test(s) || s.startsWith(";")) {
      mode = SUBHEAD_PROD.test(s) ? "p" : "m";
      continue;
    }
    if (!s.startsWith("*")) continue;
    const body = clean(lstrip(s, "*").trim());
    if (!body) continue;
    // "Richard Dodd (1–4, 6–10)": a name with only the tracks they play on, no role.
    const tracksOnly = re("^([^()–—−:]+?)\\s*\\((?:tracks?\\s*)?([\\d\\s,–—-]+(?:\\s*and\\s*\\d+)?)\\)$", "i").exec(body);
    if (tracksOnly && !ROLEY.test(tracksOnly[1]) && !/\bby\b/i.test(tracksOnly[1])) {
      const entry = { name: strip(tracksOnly[1], " ,"), roles: `Musician (tracks ${tracksOnly[2].trim().replace(/,?\s+and\s+/, " and ")})` };
      (mode === "p" ? production : musicians).push(entry);
      continue;
    }
    // A dash between digits is a track range ("tracks 1–3"), not the name/roles separator.
    // "−" (a minus sign) is sometimes typed for the dash.
    const parts = reSplitOnce(re("\\s+[–—−-]\\s+|(?<!\\d)\\s*[–—−]\\s*(?!\\d)"), body);
    let name;
    let roles;
    if (parts.length === 2) {
      [name, roles] = parts;
    } else {
      let m = re("^(.+?)\\s*[–—:]\\s*(.+)").exec(body);
      if (m) {
        [name, roles] = [m[1], m[2]];
      } else {
        m = re("^(.+?)\\s*\\((.+)\\)$").exec(body);
        if (!m) continue;
        [name, roles] = [m[1], m[2]];
      }
    }
    name = strip(name, " ,");
    roles = tidyRoles(strip(roles, " ,;"));
    // "Assistant engineers: A (track 13), B (11)" lists people under a role.
    const listed = ROLEY.test(name) && !ROLEY.test(roles) && pyLen(roles) > 60 ? peopleList(roles) : null;
    if (listed) {
      const role = name.replace(re("(?<=\\p{L}(?:er|ant|ist|or))s$"), "");
      for (const [who, tracks] of listed) {
        production.push({ name: who, roles: `${role.charAt(0).toUpperCase()}${role.slice(1)}${tracks ? ` ${tracks}` : ""}` });
      }
      continue;
    }
    if (ROLEY.test(name) && !ROLEY.test(roles)) [name, roles] = [roles, name];
    if (re("^(?:co-)?(?:produced|mastered|mixed|recorded|engineered) by\\s", "i").test(name)) continue;
    if (!name || pyLen(name) > 60 || !roles) continue;
    const first = String.fromCodePoint(roles.codePointAt(0));
    const entry = { name, roles: first.toUpperCase() + roles.slice(first.length) };
    (PLAYS.test(roles) && mode !== "p" ? musicians : production).push(entry);
  }
  if (!musicians.length && !production.length) return null;
  return { musicians, production };
}

// ---------- page resolution ----------

function infoboxOk(text, album) {
  const ib = findTemplates(text, ["Infobox album"]);
  if (!ib.length) return false;
  const kv = {};
  for (const a of splitTop(ib[0]).slice(1)) {
    if (a.includes("=")) {
      const [k, v] = splitOnce(a, "=");
      kv[k.trim().toLowerCase()] = clean(v);
    }
  }
  const art = norm(Object.hasOwn(kv, "artist") ? kv.artist : "");
  const want = norm(album.artist);
  const want2 = norm(album.artist.replace(/^the /i, ""));
  return Boolean(art) && (want.includes(art) || art.includes(want) || art.includes(want2) || want2.includes(art));
}

/**
 * True unless the album has a known year and the page's release year is more than a
 * year away from it (an artist's self-titled albums share a name: "Peter Gabriel"
 * 1977, 1978, 1980, 1982).
 */
function yearOk(text, album) {
  const want = Number.parseInt(album.year, 10);
  const got = releaseYear(text);
  return !want || !got || Math.abs(got - want) <= 1;
}

/**
 * The album's Wikipedia page as [title, wikitext], or [null, null]. With a year, the
 * "<title> (<year> album)" names Wikipedia uses for same-named albums are tried first,
 * and pages released in another year are skipped.
 * @param {{ title: string, artist: string, year?: number | string | null }} album
 */
export async function resolve(album) {
  // Page titles must match exactly, and Wikipedia uses straight quotes.
  const [t, a] = [straightQuotes(album.title), straightQuotes(album.artist)];
  const year = Number.parseInt(album.year, 10) || null;
  const named = [...(year ? [`${t} (${year} album)`, `${t} (${year} ${a} album)`] : []), `${t} (${a} album)`, `${t} (album)`, t];
  const ok = (text) => text && infoboxOk(text, album) && yearOk(text, album);
  for (const c of named) {
    const [title, text] = await wikitext(c);
    await io.sleep(400);
    if (ok(text)) return [title, text];
  }
  const q = await api({ action: "query", list: "search", srsearch: `"${t}" ${a} ${year || ""} album`.replace(/\s+/g, " "), srlimit: 5 });
  for (const r of q?.query?.search || []) {
    const [title, text] = await wikitext(r.title);
    await io.sleep(400);
    if (ok(text)) return [title, text];
  }
  return [null, null];
}

// ---------- import helpers ----------

/** The album infobox fields as an object of raw (uncleaned) values. */
export function infobox(text) {
  const ib = findTemplates(text, ["Infobox album"]);
  const kv = {};
  if (ib.length) {
    for (const a of splitTop(ib[0]).slice(1)) {
      if (a.includes("=")) {
        const [k, v] = splitOnce(a, "=");
        kv[k.trim().toLowerCase()] = v.trim();
      }
    }
  }
  return kv;
}

const field = (kv, key) => (Object.hasOwn(kv, key) ? kv[key] : "");

/** First 4-digit year in the infobox 'released' field, or null. */
export function releaseYear(text) {
  const m = re("\\b(19\\d{2}|20\\d{2})\\b").exec(field(infobox(text), "released"));
  return m ? Number(m[1]) : null;
}

/** Full-size URL of the infobox cover image on Wikipedia/Commons, or null. */
export async function coverUrl(text) {
  const raw = field(infobox(text), "cover");
  const m = /^(?:\[\[)?(?:File:|Image:)?\s*([^|\]\n]+)/u.exec(raw);
  const name = m ? m[1].trim() : "";
  if (!name) return null;
  const pages = (await api({ action: "query", titles: `File:${name}`, prop: "imageinfo", iiprop: "url" })).query.pages;
  const info = Object.values(pages)[0].imageinfo;
  return info ? info[0].url : null;
}

/**
 * Tracks and personnel from an album page's wikitext. A group artist (`artist` or the
 * infobox artist) credited as the only writer throughout is credited whole ("Wu-Tang Clan").
 * @param {string} text
 * @param {string} [artist]
 */
export function parsePage(text, artist = "") {
  const dw = writerText(allWritingLine(text) || joinUnique([lyricsLine(text), musicLine(text)].filter(Boolean)));
  let tracks = parseTracklists(text, dw);
  if (!tracks.length) tracks = parseNumbered(text, dw);
  const personnel = parsePersonnel(text) || { musicians: [], production: [] };
  const people = ["musicians", "production"].flatMap((k) => (personnel[k] || []).map((p) => p.name));
  // The artist credited as sole writer of every track, and not a person in the personnel,
  // is a group with no per-song credits ("Wu-Tang Clan"): credit it whole.
  const groups = [artist, clean(field(infobox(text), "artist"))].filter(
    (g) => g && tracks.length && tracks.every((t) => norm(t.writer) === norm(g)) && !people.some((p) => norm(p) === norm(g))
  );
  tracks = expandWriters(tracks, people, groups);
  return { tracks, personnel };
}

/**
 * Resolves an album's Wikipedia page and extracts everything the import needs:
 * { page, tracks, personnel: { musicians, production }, year, cover_url, title, artist, label, genres }.
 * Missing pieces are null/empty; validation decides what is fatal.
 * @param {string} title
 * @param {string} artist
 * @param {number | null} [year] the submitted year, used to pick between same-named albums
 * @param {string | null} [pageTitle] an explicit Wikipedia page to use instead of searching
 */
export async function albumDetails(title, artist, year = null, pageTitle = null) {
  // An explicit page (an import override) is used as it is, without the infobox artist check.
  const [page, text] = pageTitle ? await wikitext(pageTitle) : await resolve({ title, artist, year });
  if (!text) {
    return { page: null, tracks: [], personnel: { musicians: [], production: [] }, year: null, cover_url: null, title: null, artist: null, label: null, genres: [] };
  }
  const { tracks, personnel: pers } = parsePage(text, artist);
  const box = infobox(text);
  let cover = null;
  try {
    cover = await coverUrl(text);
  } catch (_) {
    cover = null;
  }
  return {
    page,
    tracks,
    personnel: pers,
    year: releaseYear(text),
    cover_url: cover,
    title: clean(field(box, "name")) || null,
    artist: clean(field(box, "artist")) || null,
    label: labelText(field(box, "label")),
    genres: genreList(field(box, "genre")),
  };
}

/** Most subgenres kept per album (Wikipedia lists run from one to a dozen). */
export const MAX_SUBGENRES = 5;

/**
 * The infobox genre field as display names, Wikipedia's order: "{{hlist|[[Grunge]]|[[alternative
 * rock]]}}" -> ["Grunge", "Alternative rock"]. Comments and references are dropped, links give
 * their text, and plain lists ("Rock, pop") are split; at most MAX_SUBGENRES, no duplicates.
 * @param {string} raw uncleaned infobox value
 * @returns {string[]}
 */
export function genreList(raw) {
  const s = String(raw || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<ref[^>]*\/>/g, "")
    .replace(/<ref[\s\S]*?<\/ref>/g, "");
  const links = [...s.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)].map((m) => m[2] || m[1]);
  const items = links.length ? links : s.replace(/\{\{[^|}]*\|?|\}\}/g, "").split(/,|<br\s*\/?>|\||\n/);
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const g = clean(item).replace(/\s+/g, " ").trim();
    if (!g || g.length > 40 || /^(file|image|category):/i.test(g) || seen.has(norm(g))) continue;
    seen.add(norm(g));
    out.push(g[0].toUpperCase() + g.slice(1));
    if (out.length === MAX_SUBGENRES) break;
  }
  return out;
}

/**
 * The infobox label field as "Island" or "Tamla / Motown" (at most three labels,
 * "Records" dropped, regional notes removed), or null.
 * @param {string} raw uncleaned infobox value
 * @returns {string | null}
 */
export function labelText(raw) {
  if (!raw) return null;
  const text = clean(String(raw).replace(/\n\s*\*+\s*/g, ", ").replace(/^\s*\*+\s*/, ""));
  const names = [];
  for (let part of text.split(/\s*[,;/]\s*/)) {
    part = part
      .replace(/\s*\([^)]*\)/g, "")
      .replace(/\s+(?:Records|Recordings|Record Company)$/i, "")
      .trim();
    if (part && !names.some((n) => n.toLowerCase() === part.toLowerCase())) names.push(part);
  }
  return names.length ? names.slice(0, 3).join(" / ") : null;
}
