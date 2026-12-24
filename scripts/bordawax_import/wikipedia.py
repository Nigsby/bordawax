"""Wikipedia album parser: track listings, writers, personnel, cover image and release year.

The parsing rules here were tuned while building data/tracks/ for the original 193
albums (they skip bonus/deluxe/reissue/live track lists, expand surname-only writer
credits, and split personnel into musicians and production). Keep behaviour changes
deliberate: every imported album's track file comes from this module.
"""

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

UA = {"User-Agent": "bordawax-import/1.0 (https://bordawax.com)"}
norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s).lower().replace("&", "and"))


def get(url, timeout=30):
    """GET with polite retries on rate limiting."""
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                time.sleep(5 * (i + 1))
                continue
            raise
    raise RuntimeError(f"rate limited: {url}")


def api(**k):
    """Wikipedia API call; retries transient API errors (rate limits, lag, internal errors)."""
    url = "https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode({**k, "format": "json"})
    for attempt in range(4):
        data = json.loads(get(url))
        code = (data.get("error") or {}).get("code", "")
        if code in ("ratelimited", "maxlag", "internal_api_error_DBQueryError", "readonly") or code.startswith("internal_api_error"):
            time.sleep(5 * (attempt + 1))
            continue
        return data
    raise RuntimeError(f"Wikipedia API kept failing ({code})")


def wikitext(title):
    d = api(action="parse", page=title, prop="wikitext", redirects=1)
    if "error" in d:
        return None, None
    return d["parse"]["title"], d["parse"]["wikitext"]["*"]


# ---------- wikitext cleanup ----------
def strip_balanced(s, o="{{", c="}}", keep=None):
    out, i, depth, start = [], 0, 0, 0
    while i < len(s):
        if s.startswith(o, i):
            if depth == 0: out.append(s[start:i]); tstart = i
            depth += 1; i += len(o); continue
        if s.startswith(c, i) and depth:
            depth -= 1; i += len(c)
            if depth == 0:
                inner = s[tstart + len(o):i - len(c)]
                out.append(keep(inner) if keep else ""); start = i
            continue
        i += 1
    if depth == 0: out.append(s[start:])
    return "".join(out)

def tmpl_keep(inner):
    name, *args = split_top(inner)
    n = name.strip().lower()
    pos = [a for a in args if "=" not in a.split("|")[0]]
    if n in ("nowrap", "small", "nobr", "lang", "transl", "noitalic", "sic") and pos:
        return pos[-1]
    if n in ("abbr",) and pos: return pos[0]
    if n in ("duration",):
        kv = dict(a.split("=", 1) for a in args if "=" in a)
        m, s = kv.get("m", "0").strip(), kv.get("s", "0").strip()
        return f"{int(m or 0)}:{int(s or 0):02d}"
    if n in ("ndash", "snd", "spaced ndash", "–"): return " – "
    if n in ("'", "'s", "'-", "-'", "' \"", "\" '"): return "'"
    if n in ("flatlist", "hlist", "plainlist", "unbulleted list", "ubl"):
        # Items are either |-separated args or "* item" bullet lines inside one arg.
        items = []
        for a in pos:
            for part in re.split(r"\n\s*\*+", "\n" + a):
                part = clean(part)
                if part:
                    items.append(part)
        return ", ".join(items)
    return ""

def split_top(s):
    parts, depth, cur, i = [], 0, [], 0
    while i < len(s):
        two = s[i:i + 2]
        if two in ("{{", "[["): depth += 1; cur.append(two); i += 2; continue
        if two in ("}}", "]]"): depth -= 1; cur.append(two); i += 2; continue
        if s[i] == "|" and depth == 0: parts.append("".join(cur)); cur = []; i += 1; continue
        cur.append(s[i]); i += 1
    parts.append("".join(cur))
    return parts

def clean(s):
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"<ref[^>]*/>", "", s)
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = strip_balanced(s, keep=tmpl_keep)
    s = re.sub(r"\[\[(?:File|Image):[^\]]*\]\]", "", s)
    s = re.sub(r"\[\[[^\]|]*\|([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"\[\[([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\s([^\]]*)\]", r"\1", s)
    s = re.sub(r"<br\s*/?>", ", ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = s.replace("'''", "").replace("''", "").replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", s).strip(" ,;")

# ---------- extraction ----------
def find_templates(text, names):
    found, i = [], 0
    pat = re.compile(r"\{\{\s*(" + "|".join(names) + r")\s*[|\n]", re.I)
    while True:
        m = pat.search(text, i)
        if not m: return found
        depth, j = 0, m.start()
        while j < len(text):
            if text.startswith("{{", j): depth += 1; j += 2; continue
            if text.startswith("}}", j):
                depth -= 1; j += 2
                if depth == 0: break
                continue
            j += 1
        found.append(text[m.start() + 2:j - 2]); i = j

NAME_SUFFIXES = {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "jnr", "snr"}


def surname(name):
    """Last name, ignoring suffixes: "Otis Jackson Jr." -> "Jackson"."""
    words = name.split()
    while len(words) > 1 and words[-1].lower() in NAME_SUFFIXES:
        words.pop()
    return words[-1] if words else ""


def surname_credit(writers):
    names = [w.strip() for w in re.split(r",|\band\b|&|/", writers) if w.strip()]
    if not names: return ""
    sur = [surname(n) for n in names]
    return "–".join(sur) if len(sur) <= 2 else ", ".join(sur)

EXTRA = re.compile(r"outtake|elektra|rhino|unreleased|alternate|single|instrumental|appendix|session|bonus|deluxe|reissue|edition|japan|mexic|expanded|anniversary|demo|\blive\b|outtake|cassette|remaster|digital|download|vinyl|dvd|b-sides|rare|disc (?:2|3|two|three)|cd ?2|cd ?3|international|us release|uk release|legacy|collector", re.I)
SIDE = re.compile(r"^\s*(?:side|disc|cd|lp)\s*(?:one|two|three|four|a|b|c|d|1|2|3|4)\b|^\s*$|track listing|original", re.I)

def parse_tracklists(text, default_writer):
    default_lyrics = lyrics_line(text)
    sec = section(text, ["Track listing", "Track listings", "Tracklist"]) or text
    # pair each template with the latest subheading above it
    items, pos = [], 0
    heads = [(m.start(), clean(m.group(1))) for m in re.finditer(r"^=+\s*(.+?)\s*=+\s*$", sec, re.M)]
    for t in find_templates(sec, ["Track listing", "Tracklisting", "Tracklist", "Track list"]):
        i = sec.find(t, pos); pos = i + len(t)
        sub = ""
        for hp, h in heads:
            if hp < i: sub = h
        items.append((sub, t))
    tracks, carried, had_side = [], "", False
    for sub, t in items:
        kv = {}
        for a in split_top(t)[1:]:
            if "=" in a:
                k, v = a.split("=", 1); kv[k.strip().lower()] = v
        head = clean(kv.get("headline", ""))
        std = re.search(r"standard|original", head, re.I) and not re.search(r"bonus|deluxe|disc 2|japan", head, re.I)
        if not std and (EXTRA.search(sub) or EXTRA.search(head)):
            if tracks: break
            continue
        nums = sorted(int(k[5:]) for k in kv if re.fullmatch(r"title\d+", k))
        if not nums: continue
        if tracks and not head and had_side: break
        had_side = had_side or bool(re.search(r"side|disc|cd|lp", head, re.I))
        if tracks and nums[0] == 1 and not re.search(r"side|disc|cd|lp", head, re.I): break
        if tracks and nums[0] == 1 and re.search(r"side\s*(?:one|a|1)\b", head, re.I): break
        aw = re.sub(r",?\s*(?:except|unless)\b.*$", "", clean(kv.get("all_writing", kv.get("all_lyrics", ""))), flags=re.I)
        carried = aw or carried
        for n in nums:
            title = clean(kv[f"title{n}"]).strip('"')
            lm = ", ".join(dict.fromkeys(x for x in (clean(kv.get(f"lyrics{n}", "")), clean(kv.get(f"music{n}", ""))) if x))
            if lm and not clean(kv.get(f"lyrics{n}", "")) and default_lyrics:
                lm = ", ".join(dict.fromkeys([default_lyrics] + [lm]))
            writer = clean(kv.get(f"writer{n}", "")) or lm or carried or default_writer
            tracks.append({"number": len(tracks) + 1, "title": title, "duration": clean(kv.get(f"length{n}", "")),
                           "writer": writer, "credit": surname_credit(writer)})
    return expand_writers(tracks)

SPLIT = r",|\band\b|&|/"

def expand_writers(tracks, people=()):
    full = []
    for t in tracks:
        t["writer"] = re.split(r";|\boriginally\b|\bincluding\b|\bincorporat", t["writer"])[0].strip(" ,")
        full += [w.strip() for w in re.split(SPLIT, t["writer"]) if len(w.strip().split()) > 1]
    full += [p for p in people if len(p.split()) > 1]
    def fix(p):
        if len(p.split()) > 1 and not re.match(r"^[A-Z]\.\s", p): return p
        sur = surname(p); ini = p[0] if re.match(r"^[A-Z]\.\s", p) else None
        cands = [f for f in full if surname(f) == sur and (not ini or f[0] == ini) and not re.match(r"^[A-Z]\.\s", f)]
        return cands[0] if cands else p
    for t in tracks:
        parts = [p.strip() for p in re.split(SPLIT, t["writer"]) if p.strip()]
        if parts:
            t["writer"] = ", ".join(dict.fromkeys(fix(p) for p in parts))
            t["credit"] = surname_credit(t["writer"])
    return tracks

SKIP_HEAD = re.compile(r"outtake|unreleased|alternate|session|bonus|deluxe|reissue|edition|disc (?:2|two|3)|japan|expanded|anniversary|demo|live|outtake|cassette|remaster|digital|international|cd2|personnel", re.I)

def parse_numbered(text, default_writer):
    sec = section(text, ["Track listing", "Track listings", "Tracklist", "Songs"])
    if not sec: return []
    tracks, skipping = [], False
    for line in sec.splitlines():
        s = line.strip()
        if not s: continue
        if s.startswith("=") or s.startswith(";") or (s.startswith("'''") and s.endswith("'''")):
            h = clean(s.strip("=;"))
            if tracks and SKIP_HEAD.search(h):
                skipping = True
            continue
        if skipping or not s.startswith("#") or s.startswith("##") or s.startswith("#:") or s.startswith("#*"):
            continue
        body = clean(s.lstrip("#").strip())
        m = re.match(r'^"(.+?)"\s*\((\d{1,2}:\d{2})\)\s*(?:\(([^()]*)\))?', body)
        if m:
            m2 = (m.group(1), m.group(3), m.group(2))
        else:
            m2 = None
        m = None if m2 else re.match(r'^"?(.+?)"?\s*(?:\(([^()]*(?:\([^()]*\)[^()]*)*)\))?\s*[–—-]\s*(\d{1,2}:\d{2})', body)
        if m2:
            title, writer, dur = m2[0], (m2[1] or "").strip(), m2[2]
            if writer and re.search(r"\bfrom\b", writer): writer = ""
        elif m:
            title, writer, dur = m.group(1).strip('"'), (m.group(2) or "").strip(), m.group(3)
        else:
            m = re.match(r'^"(.+?)"\s*(?:\((.*)\))?\s*$', body)
            if not m: continue
            title, writer, dur = m.group(1), (m.group(2) or "").strip(), ""
        if writer and re.search(r"\d:\d\d|feat|featuring|instrumental|reprise|version|live|remix|edit", writer, re.I):
            writer = ""
        writer = writer or default_writer
        tracks.append({"number": len(tracks) + 1, "title": title.strip(), "duration": dur,
                       "writer": writer, "credit": surname_credit(writer)})
    return expand_writers(tracks)

ABBREV = re.compile(r"\b(Jr|Sr|St|Dr|Mr|Mrs|Ms|Jnr|Snr)\.")


def _credit_line(text, pattern):
    """Matches a credit sentence ("All tracks written by ...") on wiki-cleaned lines.

    Markup is stripped first so links like [[Madlib|Otis Jackson Jr.]] can't cut the
    match short, and name abbreviations (Jr., St.) don't end the sentence.
    """
    for line in text.splitlines():
        if not re.search(r"\b[Aa]ll\b", line):
            continue
        cleaned = ABBREV.sub(lambda m: m.group(1) + "\u2024", clean(line))
        m = re.search(pattern, cleaned)
        if m:
            return m.group(1).replace("\u2024", ".").strip(" ,")
    return ""


def music_line(text):
    return _credit_line(text, r"[Aa]ll music (?:is |was )?(?:composed|written) by (.+?)(?:,? (?:except|unless)|[.;]|$)")


def lyrics_line(text):
    return _credit_line(text, r"[Aa]ll lyrics (?:are )?written by (.+?)(?:,? (?:except|unless)|[.;]|$)")


def all_writing_line(text):
    found = _credit_line(
        text,
        r"[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)(?: are)?(?: written| composed)(?: and (?:composed|written|produced))? by (.+?)(?:,? (?:except|unless)|[.;]| \(|$)",
    )
    if found:
        return found
    return _credit_line(
        text,
        r"[Aa]ll (?:songs|tracks|music and lyrics|lyrics and music)[^.]*?(?:written|composed)(?: and (?:composed|written|produced))? by (.+?)(?:,? (?:except|unless)|\.|$)",
    )


def section(text, names):
    for nm in names:
        m = re.search(r"^(=+)\s*" + nm + r"\s*\1\s*$", text, re.M | re.I)
        if m:
            lvl = len(m.group(1))
            rest = text[m.end():]
            e = re.search(r"^={1," + str(lvl) + r"}[^=].*?={1," + str(lvl) + r"}\s*$", rest, re.M)
            return rest[:e.start()] if e else rest
    return ""

PROD_WORDS = re.compile(r"produc|engineer|mix|master|design|art direction|artwork|photograph|sleeve|liner|arrang|recording|direction|layout|cover|a&r|programm", re.I)
SUBHEAD_PROD = re.compile(r"technical|production|additional personnel|design|artwork|packaging", re.I)

def parse_personnel(text):
    sec = section(text, ["Personnel", "Personnel and credits", "Credits and personnel", "Credits"])
    if not sec: return None
    musicians, production, mode = [], [], "m"
    for line in sec.splitlines():
        s = line.strip()
        if not s: continue
        if s.startswith("="):
            mode = "p" if SUBHEAD_PROD.search(s) else "m"; continue
        if re.match(r"^'''.*'''$", s) or re.match(r"^;", s):
            mode = "p" if SUBHEAD_PROD.search(s) else "m"; continue
        if not s.startswith("*"): continue
        body = clean(s.lstrip("*").strip())
        if not body: continue
        parts = re.split(r"\s+[–—-]\s+|\s*[–—]\s*", body, maxsplit=1)
        if len(parts) == 2:
            name, roles = parts
        else:
            m = re.match(r"(.+?)\s*[–—:]\s*(.+)", body)
            if m: name, roles = m.groups()
            else:
                m = re.match(r"(.+?)\s*\((.+)\)$", body)
                if not m: continue
                name, roles = m.groups()
        name, roles = name.strip(" ,"), roles.strip(" ,;")
        ROLEY = r"produc|engineer|mix|master|design|direction|artwork|photograph|lettering|styling|arrang|assist|recorded|conduct|liner|management|a&r|programm|vocals?\b|guitars?\b|bass\b|drums\b|keyboards?\b|piano\b|percussion\b|strings\b|horns\b"
        if re.search(ROLEY, name, re.I) and not re.search(ROLEY, roles, re.I):
            name, roles = roles, name
        if re.match(r"(?:co-)?(?:produced|mastered|mixed|recorded|engineered) by\s", name, re.I):
            continue
        if not name or len(name) > 60 or not roles: continue
        entry = {"name": name, "roles": roles[0].upper() + roles[1:]}
        plays = re.search(r"vocal|sing|guitar|bass|drum|piano|keyboard|synth|percussion|organ|sax|trumpet|trombone|violin|viola|cello|string|horn|flute|harmonica|rap|verse|clap|tambourine|mellotron|clavinet|turntable|scratch|harp|banjo|mandolin|sitar|vibraphone|marimba|programming|sampl|beatbox|whistl|choir|chorus|instrument|bells|conga|bongo|fiddle|clarinet|oboe|accordion|ukulele|dulcimer|moog|rhodes|wurlitzer|voice|spoken|lead|backing", roles, re.I)
        (musicians if plays and mode != "p" else production).append(entry)
    if not musicians and not production: return None
    return {"musicians": musicians, "production": production}

# ---------- page resolution ----------
def infobox_ok(text, album):
    ib = find_templates(text, ["Infobox album"])
    if not ib: return False
    kv = {}
    for a in split_top(ib[0])[1:]:
        if "=" in a:
            k, v = a.split("=", 1); kv[k.strip().lower()] = clean(v)
    art, want = norm(kv.get("artist", "")), norm(album["artist"])
    want2 = norm(re.sub(r"^the ", "", album["artist"], flags=re.I))
    return bool(art) and (art in want or want in art or want2 in art or art in want2)

def resolve(album):
    t, a = album["title"], album["artist"]
    cands = [f"{t} ({a} album)", f"{t} (album)", t]
    for c in cands:
        title, text = wikitext(c)
        time.sleep(0.4)
        if text and infobox_ok(text, album): return title, text
    q = api(action="query", list="search", srsearch=f'"{t}" {a} album', srlimit=5)
    for r in q.get("query", {}).get("search", []):
        title, text = wikitext(r["title"]); time.sleep(0.4)
        if text and infobox_ok(text, album): return title, text
    return None, None


# ---------- import helpers (added for scripts/import_albums.py) ----------
def infobox(text):
    """Returns the album infobox fields as a dict of raw (uncleaned) values."""
    ib = find_templates(text, ["Infobox album"])
    kv = {}
    if ib:
        for a in split_top(ib[0])[1:]:
            if "=" in a:
                k, v = a.split("=", 1)
                kv[k.strip().lower()] = v.strip()
    return kv


def release_year(text):
    """First 4-digit year in the infobox 'released' field, or None."""
    m = re.search(r"\b(19\d{2}|20\d{2})\b", infobox(text).get("released", ""))
    return int(m.group(1)) if m else None


def cover_url(text):
    """Full-size URL of the infobox cover image on Wikipedia/Commons, or None."""
    raw = infobox(text).get("cover", "")
    m = re.match(r"(?:\[\[)?(?:File:|Image:)?\s*([^|\]\n]+)", raw)
    name = m.group(1).strip() if m else ""
    if not name:
        return None
    pages = api(action="query", titles=f"File:{name}", prop="imageinfo", iiprop="url")["query"]["pages"]
    info = next(iter(pages.values())).get("imageinfo")
    return info[0]["url"] if info else None


def album_details(title, artist):
    """Resolves an album's Wikipedia page and extracts everything the import needs.

    Returns a dict: page, tracks (list), personnel ({musicians, production}), year,
    cover_url. Missing pieces are None/empty; validation decides what is fatal.
    """
    page, text = resolve({"title": title, "artist": artist})
    if not text:
        return {"page": None, "tracks": [], "personnel": {"musicians": [], "production": []}, "year": None, "cover_url": None,
                "title": None, "artist": None}
    dw = all_writing_line(text) or ", ".join(dict.fromkeys(x for x in (lyrics_line(text), music_line(text)) if x))
    tracks = parse_tracklists(text, dw) or parse_numbered(text, dw)
    pers = parse_personnel(text) or {"musicians": [], "production": []}
    people = [p["name"] for k in ("musicians", "production") for p in pers.get(k, [])]
    tracks = expand_writers(tracks, people)
    try:
        cover = cover_url(text)
    except Exception:
        cover = None
    return {"page": page, "tracks": tracks, "personnel": pers, "year": release_year(text), "cover_url": cover,
            "title": clean(infobox(text).get("name", "")) or None, "artist": clean(infobox(text).get("artist", "")) or None}
