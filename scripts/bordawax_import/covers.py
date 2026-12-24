"""Album cover lookup and image checks.

Order of preference, based on what worked when the original 193 covers were fetched:
1. iTunes artist catalogue, strict title + artist match, original release preferred
   (1000x1000 artwork). Singles, EPs, compilations and karaoke/tribute releases are excluded.
2. The Wikipedia album infobox image (typically the original sleeve).
"""

import json
import re
import struct
import time
import urllib.parse

from .wikipedia import get, norm

BAD_RELEASE = re.compile(r"\b(single|ep|best of|greatest hits|very best|live at|tribute|karaoke|instrumental)\b", re.I)
EDITION_SUFFIX = re.compile(
    r"\s*[\(\[][^\)\]]*(remaster|version|edition|deluxe|mix|anniversary|expanded|bonus|mono|stereo|live)[^\)\]]*[\)\]]\s*$",
    re.I,
)


def image_info(data):
    """Returns (extension, width, height) for JPEG/PNG bytes, or (None, 0, 0)."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        width, height = struct.unpack(">II", data[16:24])
        return ".png", width, height
    if data[:3] == b"\xff\xd8\xff":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            length = struct.unpack(">H", data[i + 2 : i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                height, width = struct.unpack(">HH", data[i + 5 : i + 9])
                return ".jpg", width, height
            i += 2 + length
        return ".jpg", 0, 0
    return None, 0, 0


def _title_ok(collection, title):
    return norm(EDITION_SUFFIX.sub("", collection)) == norm(title)


def _artist_ok(name, artist):
    a, b = norm(name), norm(artist)
    return bool(a) and (a == b or a in b or b in a)


def _itunes(path, params):
    data = json.loads(get(f"https://itunes.apple.com/{path}?{urllib.parse.urlencode(params)}"))
    time.sleep(3)  # iTunes rate-limits aggressively
    return data.get("results", [])


def itunes_cover(title, artist, year=None):
    """Best strict iTunes match as (artwork_url, description), or (None, None)."""
    def best(candidates):
        ok = [
            r
            for r in candidates
            if r.get("wrapperType") in (None, "collection")
            and r.get("artworkUrl100")
            and _title_ok(r.get("collectionName", ""), title)
            and _artist_ok(r.get("artistName", ""), artist)
            and not BAD_RELEASE.search(r.get("collectionName", ""))
        ]
        ok.sort(
            key=lambda r: (
                bool(EDITION_SUFFIX.search(r["collectionName"])),
                abs(int((r.get("releaseDate") or "0")[:4] or 0) - int(year or 0)) if year else 0,
            )
        )
        return ok[0] if ok else None

    for country in ("US", "GB"):
        hit = best(_itunes("search", {"term": f"{artist} {title}", "entity": "album", "limit": 50, "country": country}))
        if not hit:
            for artist_row in _itunes("search", {"term": artist, "entity": "musicArtist", "limit": 3, "country": country}):
                if not _artist_ok(artist_row.get("artistName", ""), artist):
                    continue
                hit = best(_itunes("lookup", {"id": artist_row["artistId"], "entity": "album", "limit": 200, "country": country}))
                if hit:
                    break
        if hit:
            url = hit["artworkUrl100"].replace("100x100bb", "1000x1000bb")
            return url, f'iTunes: {hit["artistName"]} - {hit["collectionName"]}'
    return None, None


def fetch_cover(title, artist, year=None, wikipedia_url=None):
    """Downloads the best available cover.

    Returns dict(data, ext, width, height, source) or None when nothing usable was found.
    """
    attempts = []
    try:
        url, desc = itunes_cover(title, artist, year)
        if url:
            attempts.append((url, desc))
    except Exception as exc:  # network trouble shouldn't stop the Wikipedia fallback
        attempts.append((None, f"iTunes lookup failed: {exc}"))
    if wikipedia_url:
        attempts.append((wikipedia_url, f"Wikipedia: {wikipedia_url.rsplit('/', 1)[-1]}"))

    for url, desc in attempts:
        if not url:
            continue
        try:
            data = get(url)
        except Exception:
            continue
        ext, width, height = image_info(data)
        if ext:
            return {"data": data, "ext": ext, "width": width, "height": height, "source": desc}
    return None
