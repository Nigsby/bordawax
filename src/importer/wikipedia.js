/**
 * @fileoverview Wikipedia album parser: track listings, writers, personnel, cover
 * image and release year. A faithful JavaScript port of
 * scripts/bordawax_import/wikipedia.py, whose rules were tuned while building
 * data/tracks/ for the original albums (they skip bonus/deluxe/reissue/live track
 * lists, expand surname-only writer credits, and split personnel into musicians and
 * production). Keep behaviour changes deliberate, and check them with
 * scripts/importer_parity.mjs.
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

export const norm = (s) => String(s).toLowerCase().replaceAll("&", "and").replace(/[^a-z0-9]/g, "");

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

const KEEP_LAST = ["nowrap", "small", "nobr", "lang", "transl", "noitalic", "sic"];
const LISTS = ["flatlist", "hlist", "plainlist", "unbulleted list", "ubl"];

function tmplKeep(inner) {
  const [name, ...args] = splitTop(inner);
  const n = name.trim().toLowerCase();
  const pos = args.filter((a) => !a.split("|")[0].includes("="));
  if (KEEP_LAST.includes(n) && pos.length) return pos[pos.length - 1];
  if (n === "abbr" && pos.length) return pos[0];
  if (n === "duration") {
    const kv = Object.fromEntries(args.filter((a) => a.includes("=")).map((a) => splitOnce(a, "=")));
    const m = (kv.m ?? "0").trim();
    const s = (kv.s ?? "0").trim();
    return `${pyInt(m || 0)}:${String(pyInt(s || 0)).padStart(2, "0")}`;
  }
  if (["ndash", "snd", "spaced ndash", "–"].includes(n)) return " – ";
  if (["'", "'s", "'-", "-'", "' \"", "\" '"].includes(n)) return "'";
  if (LISTS.includes(n)) {
    // Items are either |-separated args or "* item" bullet lines inside one arg.
    const items = [];
    for (const a of pos) {
      for (let part of `\n${a}`.split(/\n\s*\*+/)) {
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
  s = s.replaceAll("'''", "").replaceAll("''", "").replaceAll("&nbsp;", " ");
  return strip(s.replace(/\s+/g, " "), " ,;");
}

// ---------- extraction ----------

export function findTemplates(text, names) {
  const found = [];
  let i = 0;
  const pat = re(`\\{\\{\\s*(${names.join("|")})\\s*[|\\n]`, "gi");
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
  return w.length ? w[w.length - 1] : "";
}

const SPLIT = re(",|\\band\\b|&|/", "g");

export function surnameCredit(writers) {
  const names = writers.split(SPLIT).map((w) => w.trim()).filter(Boolean);
  if (!names.length) return "";
  const sur = names.map(surname);
  return sur.length <= 2 ? sur.join("–") : sur.join(", ");
}

const EXTRA = re(
  "outtake|elektra|rhino|unreleased|alternate|single|instrumental|appendix|session|bonus|deluxe|reissue|edition|japan|mexic|expanded|anniversary|demo|\\blive\\b|outtake|cassette|remaster|digital|download|vinyl|dvd|b-sides|rare|disc (?:2|3|two|three)|cd ?2|cd ?3|international|us release|uk release|legacy|collector",
  "i"
);
const SIDE_WORDS = /side|disc|cd|lp/i;

export function parseTracklists(text, defaultWriter) {
  const defaultLyrics = lyricsLine(text);
  const sec = section(text, ["Track listing", "Track listings", "Tracklist"]) || text;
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
    if (!std && (EXTRA.test(sub) || EXTRA.test(head))) {
      if (tracks.length) break;
      continue;
    }
    const nums = Object.keys(kv)
      .filter((k) => /^title\d+$/.test(k))
      .map((k) => pyInt(k.slice(5)))
      .sort((a, b) => a - b);
    if (!nums.length) continue;
    if (tracks.length && !head && hadSide) break;
    hadSide = hadSide || SIDE_WORDS.test(head);
    if (tracks.length && nums[0] === 1 && !SIDE_WORDS.test(head)) break;
    if (tracks.length && nums[0] === 1 && re("side\\s*(?:one|a|1)\\b", "i").test(head)) break;
    const allWriting = Object.hasOwn(kv, "all_writing") ? kv.all_writing : get("all_lyrics");
    const aw = clean(allWriting).replace(re(",?\\s*(?:except|unless)\\b.*$", "gi"), "");
    carried = aw || carried;
    for (const n of nums) {
      const title = strip(clean(kv[`title${n}`]), '"');
      const lyrics = clean(get(`lyrics${n}`));
      let lm = joinUnique([lyrics, clean(get(`music${n}`))].filter(Boolean));
      if (lm && !lyrics && defaultLyrics) lm = joinUnique([defaultLyrics, lm]);
      const writer = clean(get(`writer${n}`)) || lm || carried || defaultWriter;
      tracks.push({ number: tracks.length + 1, title, duration: clean(get(`length${n}`)), writer, credit: surnameCredit(writer) });
    }
  }
  return expandWriters(tracks);
}

const INITIAL = /^[A-Z]\.\s/u;

export function expandWriters(tracks, people = []) {
  const full = [];
  for (const t of tracks) {
    t.writer = strip(t.writer.split(re(";|\\boriginally\\b|\\bincluding\\b|\\bincorporat"))[0], " ,");
    full.push(...t.writer.split(SPLIT).map((w) => w.trim()).filter((w) => words(w).length > 1));
  }
  full.push(...people.filter((p) => words(p).length > 1));
  const fix = (p) => {
    if (words(p).length > 1 && !INITIAL.test(p)) return p;
    const sur = surname(p);
    const ini = INITIAL.test(p) ? p[0] : null;
    const cands = full.filter((f) => surname(f) === sur && (!ini || f[0] === ini) && !INITIAL.test(f));
    return cands.length ? cands[0] : p;
  };
  for (const t of tracks) {
    const parts = t.writer.split(SPLIT).map((p) => p.trim()).filter(Boolean);
    if (parts.length) {
      t.writer = joinUnique(parts.map(fix));
      t.credit = surnameCredit(t.writer);
    }
  }
  return tracks;
}

const SKIP_HEAD = re(
  "outtake|unreleased|alternate|session|bonus|deluxe|reissue|edition|disc (?:2|two|3)|japan|expanded|anniversary|demo|live|outtake|cassette|remaster|digital|international|cd2|personnel",
  "i"
);

export function parseNumbered(text, defaultWriter) {
  const sec = section(text, ["Track listing", "Track listings", "Tracklist", "Songs"]);
  if (!sec) return [];
  const tracks = [];
  let skipping = false;
  for (const line of splitlines(sec)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith("=") || s.startsWith(";") || (s.startsWith("'''") && s.endsWith("'''"))) {
      const h = clean(strip(s, "=;"));
      if (tracks.length && SKIP_HEAD.test(h)) skipping = true;
      continue;
    }
    if (skipping || !s.startsWith("#") || s.startsWith("##") || s.startsWith("#:") || s.startsWith("#*")) continue;
    const body = clean(lstrip(s, "#").trim());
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
    writer = writer || defaultWriter;
    tracks.push({ number: tracks.length + 1, title: title.trim(), duration: dur, writer, credit: surnameCredit(writer) });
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

const MUSIC_LINE = re("[Aa]ll music (?:is |was )?(?:composed|written) by (.+?)(?:,? (?:except|unless)|[.;]|$)");
const LYRICS_LINE = re("[Aa]ll lyrics (?:are )?written by (.+?)(?:,? (?:except|unless)|[.;]|$)");
const WRITING_LINE = re(
  "[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)(?: are)?(?: written| composed)(?: and (?:composed|written|produced))? by (.+?)(?:,? (?:except|unless)|[.;]| \\(|$)"
);
const WRITING_LINE_LOOSE = re(
  "[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)[^.]*?(?:written|composed)(?: and (?:composed|written|produced))? by (.+?)(?:,? (?:except|unless)|\\.|$)"
);

export const musicLine = (text) => creditLine(text, MUSIC_LINE);
export const lyricsLine = (text) => creditLine(text, LYRICS_LINE);
export const allWritingLine = (text) => creditLine(text, WRITING_LINE) || creditLine(text, WRITING_LINE_LOOSE);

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
    const parts = reSplitOnce(re("\\s+[–—-]\\s+|\\s*[–—]\\s*"), body);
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
    roles = strip(roles, " ,;");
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

export async function resolve(album) {
  const { title: t, artist: a } = album;
  for (const c of [`${t} (${a} album)`, `${t} (album)`, t]) {
    const [title, text] = await wikitext(c);
    await io.sleep(400);
    if (text && infoboxOk(text, album)) return [title, text];
  }
  const q = await api({ action: "query", list: "search", srsearch: `"${t}" ${a} album`, srlimit: 5 });
  for (const r of q?.query?.search || []) {
    const [title, text] = await wikitext(r.title);
    await io.sleep(400);
    if (text && infoboxOk(text, album)) return [title, text];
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
 * Resolves an album's Wikipedia page and extracts everything the import needs:
 * { page, tracks, personnel: { musicians, production }, year, cover_url, title, artist }.
 * Missing pieces are null/empty; validation decides what is fatal.
 * @param {string} title
 * @param {string} artist
 */
export async function albumDetails(title, artist) {
  const [page, text] = await resolve({ title, artist });
  if (!text) {
    return { page: null, tracks: [], personnel: { musicians: [], production: [] }, year: null, cover_url: null, title: null, artist: null };
  }
  const dw = allWritingLine(text) || joinUnique([lyricsLine(text), musicLine(text)].filter(Boolean));
  let tracks = parseTracklists(text, dw);
  if (!tracks.length) tracks = parseNumbered(text, dw);
  const pers = parsePersonnel(text) || { musicians: [], production: [] };
  const people = ["musicians", "production"].flatMap((k) => (pers[k] || []).map((p) => p.name));
  tracks = expandWriters(tracks, people);
  let cover = null;
  try {
    cover = await coverUrl(text);
  } catch (_) {
    cover = null;
  }
  const box = infobox(text);
  return {
    page,
    tracks,
    personnel: pers,
    year: releaseYear(text),
    cover_url: cover,
    title: clean(field(box, "name")) || null,
    artist: clean(field(box, "artist")) || null,
  };
}
