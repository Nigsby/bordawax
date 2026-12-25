#!/usr/bin/env python3
"""Review approved album submissions (retired importer, kept for reference and --dry-run).

RETIRED: albums are now imported from the site (Admin -> Imports), by the queue
consumer in src/imports.js, which uses the JavaScript port of this importer in
src/importer/ and writes to D1 and R2. This script no longer writes files; only
--dry-run (review what the Python importer would produce) still works. The parsing
code in bordawax_import/ stays as the reference for scripts/importer_parity.mjs.

What it used to do:

For each album you approved on the site's admin page, this script:
  1. finds the album on Wikipedia and extracts the original-edition track listing,
     writers and personnel (source: "wikipedia"),
  2. downloads the cover (iTunes strict match first, then the Wikipedia infobox image),
  3. validates everything (slug, genre, year, cover size, tracks, clashes), and
  4. writes assets/covers/<slug>.jpg|png, data/tracks/<slug>.json, the albums.json entry,
     and the VERIFIED_ORIGINAL_COVERS / TRACK_SLUGS / TRACK_SLUG_ALIASES entries in js/art.js.

Albums that fail validation are skipped entirely. lists.json is not touched: it holds
the published source lists, while user lists live in the database.

Typical flow:
  BORDAWAX_IMPORT_TOKEN=... python3 scripts/import_albums.py --dry-run   # review the plan
  BORDAWAX_IMPORT_TOKEN=... python3 scripts/import_albums.py             # write the files
  git diff --stat && git add -A && git commit && git push                # review, then deploy
  BORDAWAX_IMPORT_TOKEN=... python3 scripts/import_albums.py --mark-imported

--mark-imported tells the site the albums are live, which converts users' pending list
entries into real catalogue albums so they start counting. The API refuses until the
deploy containing the album is live.
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from bordawax_import import covers, wikipedia  # noqa: E402
from bordawax_import.catalog import Catalog  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

RETIRED = (
    "Album imports now run on the site: approve the submission (or press Import / Retry) under\n"
    "Admin -> Imports at https://bordawax.com/#/admin/imports. This script no longer writes\n"
    "data/ or js/art.js (the catalogue lives in D1 and R2). Use --dry-run to preview only."
)


class DeployNotLive(Exception):
    """The site doesn't serve the new album yet (its deploy hasn't finished)."""


def api_request(base, token, path, method="GET"):
    req = urllib.request.Request(
        f"{base.rstrip('/')}{path}",
        method=method,
        headers={"Authorization": f"Bearer {token}", "User-Agent": "bordawax-import/1.0", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.loads(res.read() or b"null")
    except urllib.error.HTTPError as exc:
        try:
            message = json.loads(exc.read()).get("error")
        except Exception:
            message = None
        if exc.code == 409 and "not in the deployed albums.json" in (message or ""):
            raise DeployNotLive(message) from exc
        raise SystemExit(f"API {method} {path} failed: {exc.code} {message or exc.reason}") from exc


def load_queue(args):
    if args.from_file:
        with open(args.from_file, encoding="utf-8") as f:
            data = json.load(f)
        return data.get("submissions", data) if isinstance(data, dict) else data
    token = os.environ.get("BORDAWAX_IMPORT_TOKEN")
    if not token:
        raise SystemExit("Set BORDAWAX_IMPORT_TOKEN (the ADMIN_IMPORT_TOKEN secret) or use --from-file")
    return api_request(args.api, token, "/api/admin/import-queue")["submissions"]


def plan_album(sub):
    """Fetches and assembles everything for one submission (no files written)."""
    slug = sub["album_slug"]
    details = wikipedia.album_details(sub["title"], sub["artist"])
    year = sub.get("year") or details["year"]
    # Prefer Wikipedia's capitalisation when it names the same album (submissions are often typed in lower case).
    title, artist = sub["title"].strip(), sub["artist"].strip()
    if details.get("title") and wikipedia.norm(details["title"]) == wikipedia.norm(title):
        title = details["title"]
    if details.get("artist") and wikipedia.norm(details["artist"]) == wikipedia.norm(artist):
        artist = details["artist"]
    entry = {
        "artist": artist,
        "genre": sub.get("genre"),
        "label": (sub.get("label") or "").strip(),
        "note": (sub.get("note") or "").strip(),
        "title": title,
        "year": int(year) if year else None,
    }
    tracks = [
        {
            "number": i,
            "title": t["title"],
            "duration": t["duration"],
            "writer": t["writer"],
            "credit": t.get("credit") or t["writer"],
        }
        for i, t in enumerate(details["tracks"], start=1)
    ]
    cover = covers.fetch_cover(entry["title"], entry["artist"], entry["year"], details["cover_url"])
    return {
        "submission_id": sub.get("id"),
        "slug": slug,
        "entry": entry,
        "page": details["page"],
        "wikipedia_year": details["year"],
        "cover": cover,
        "tracks": {"slug": slug, "source": "wikipedia", "tracks": tracks, "personnel": details["personnel"]},
        "errors": [],
        "warnings": [],
    }


def print_plan(plan, catalog):
    ok = not plan["errors"]
    entry = plan["entry"]
    print(f"\n{'OK  ' if ok else 'SKIP'} {plan['slug']}")
    print(f"     {entry['title']} - {entry['artist']} ({entry.get('year')}) | {entry.get('genre')} | {entry.get('label')}")
    print(f"     Wikipedia: {plan['page'] or 'not found'}")
    if plan["cover"]:
        c = plan["cover"]
        print(f"     Cover: {c['source']} ({c['width']}x{c['height']}, {len(c['data']) // 1024} KB) -> {catalog.cover_relpath(plan)}")
    t = plan["tracks"]
    print(f"     Tracks: {len(t['tracks'])} | musicians {len(t['personnel']['musicians'])} | production {len(t['personnel']['production'])}")
    for err in plan["errors"]:
        print(f"     ERROR: {err}")
    for warn in plan["warnings"]:
        print(f"     warn:  {warn}")


def mark_imported(args):
    token = os.environ.get("BORDAWAX_IMPORT_TOKEN")
    if not token:
        raise SystemExit("Set BORDAWAX_IMPORT_TOKEN to mark albums as imported")
    catalog = Catalog(args.repo)
    queue = api_request(args.api, token, "/api/admin/import-queue")["submissions"]
    ready = [s for s in queue if s["album_slug"] in catalog.albums and (not args.only or s["album_slug"] in args.only)]
    if not ready:
        print("No approved submissions are in the local albums.json yet.")
        return
    waiting = 0
    for sub in ready:
        try:
            api_request(args.api, token, f"/api/admin/import-queue/{sub['id']}/imported", method="POST")
            print(f"Marked imported: {sub['album_slug']}")
        except DeployNotLive:
            waiting += 1
            print(f"Not live yet: {sub['album_slug']} (the deploy is still rolling out)")
    if waiting:
        print("Wait a minute or two for the deploy to finish, then run --mark-imported again.")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--api", default=os.environ.get("BORDAWAX_API", "https://bordawax.com"), help="site base URL")
    parser.add_argument("--repo", default=REPO, help="repository root to update (default: this repo)")
    parser.add_argument("--from-file", help="read submissions from a JSON file instead of the API")
    parser.add_argument("--only", nargs="+", metavar="SLUG", help="only import these album slugs")
    parser.add_argument("--dry-run", action="store_true", help="show what would be imported without writing files")
    parser.add_argument("--mark-imported", action="store_true", help="after deploying, tell the site the albums are live")
    args = parser.parse_args()

    if args.mark_imported or not args.dry_run:
        raise SystemExit(RETIRED)

    queue = load_queue(args)
    if args.only:
        queue = [s for s in queue if s.get("album_slug") in args.only]
    if not queue:
        print("No approved submissions waiting to be imported.")
        return

    catalog = Catalog(args.repo)
    plans, seen = [], set()
    for sub in queue:
        if not sub.get("album_slug"):
            print(f"\nSKIP {sub.get('title')}: no album slug (approve it on the admin page first)")
            continue
        print(f"Fetching {sub['title']} - {sub['artist']}...", flush=True)
        plan = None
        for attempt in range(2):  # one retry for transient network / API failures
            try:
                plan = plan_album(sub)
                break
            except Exception as exc:
                if attempt:
                    print(f"\nSKIP {sub['album_slug']}: lookup failed ({exc!r}); run the import again")
                else:
                    time.sleep(5)
        if plan is None:
            continue
        catalog.validate(plan)
        if plan["slug"] in seen:
            plan["errors"].append("duplicate slug in this import batch")
        seen.add(plan["slug"])
        plans.append(plan)

    for plan in plans:
        print_plan(plan, catalog)

    good = [p for p in plans if not p["errors"]]
    print(f"\n{len(good)} of {len(plans)} album(s) ready to import.")
    if args.dry_run or not good:
        if args.dry_run:
            print("Dry run: no files written.")
        return

    written = catalog.write(good)
    print("\nWrote:")
    for path in written:
        print(f"  {path}")
    print("\nCommit every file above, including the new ones (`git commit -a` alone skips them):")
    print(f"  git add {' '.join(written)}")
    print(
        "\nNext: review with `git diff`, commit and push. Once the deploy is live, run\n"
        "  python3 scripts/import_albums.py --mark-imported\n"
        "so users' pending list entries become catalogue albums and start counting."
    )


if __name__ == "__main__":
    main()
