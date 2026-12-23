# bordawax

A personal Top 100 Albums archive and listening log published at **[bordawax.com](https://bordawax.com/)**.

## Overview

`bordawax` is built as a lightweight, Git-backed static site so the archive stays fast, portable, and easy to curate over time without heavy server infrastructure. Changes pushed to `main` automatically deploy via Cloudflare Workers Static Assets.

## Repository Structure

```
bordawax/
├── index.html            # Entry point and page layout
├── js/
│   ├── app.js            # Entry point: shared UI/filter state and event wiring
│   ├── config.js         # Data paths, cache keys, list metadata, weight presets, helpers
│   ├── data.js           # Catalog loading, weighted Borda consensus, filter/sort
│   ├── ui.js             # DOM references, rendering, modals, notifications
│   └── art.js            # Cover art resolution, iTunes lookup queue, localStorage cache, album detail loader
├── styles/
│   ├── tokens.css        # Design tokens (colours, fonts)
│   └── main.css          # Global styles (imports tokens.css)
├── data/
│   ├── albums.json       # Album catalog keyed by slug (artist, title, year, genre, label, note)
│   ├── lists.json        # Source ranked lists, each an ordered array of album slugs
│   └── tracks/           # Per-album tracklist and credits: <slug>.json
├── assets/
│   └── covers/           # Local cover art: <slug>.jpg / <slug>.png
├── wrangler.jsonc        # Cloudflare Worker config (serves the repo root as static assets)
├── .assetsignore         # Files excluded from the deployed site
└── README.md
```

## Data Model

- **Slugs** are the shared key across the project, formatted as `<title>-<artist>` (e.g. `blue-joni-mitchell`).
- **`albums.json`** holds the catalog under an `albums` object keyed by slug.
- **`lists.json`** holds source rankings under a `lists` object; the consensus ranking is calculated from these with a weighted Borda count.
- **`data/tracks/<slug>.json`** holds `slug`, `source`, and a `tracks` array (`number`, `title`, `duration`, `writer`, `credit`).
- **`assets/covers/<slug>.(jpg|png)`** provides local cover art; albums without a local cover fall back to an iTunes lookup cached in `localStorage`.

### Adding album details

1. Add `data/tracks/<slug>.json` using a slug that exists in `albums.json`.
2. Add the cover to `assets/covers/<slug>.jpg` (or `.png`).
3. Commit both together, e.g. `Add <Album> cover art and credits JSON`.

## Deployment

Pushing to `main` on `origin` deploys automatically via Cloudflare Workers Static Assets. Because `wrangler.jsonc` serves the repository root (`"directory": "."`), anything not listed in `.assetsignore` is publicly served. Add new non-site files (notes, scripts, OS files) there.

## Local Workflow

This repository uses a personal SSH alias (`github-personal`) to keep personal commits and credentials separate from work accounts. The `origin` remote is `git@github-personal:Nigsby/bordawax.git`.

To preview locally, serve the repo root with any static server (ES modules don't load from `file://`), e.g.:

```sh
python3 -m http.server 8000
```

## To Do

All 193 albums in `albums.json` have a track file in `data/tracks/`. 17 are hand-checked (`"source": "canonical"`); the other 176 were imported from Wikipedia (`"source": "wikipedia"`) and still need review.

### Review imported track files

- [ ] Review the 176 `wikipedia` files (original edition tracklist, writers, personnel) and promote each to `canonical` once checked.

### Fix known data errors

- [ ] Blue (Joni Mitchell): track 9 is a placeholder ("California (alt / Side B opener check)"); "Carey" is missing and the running order needs correcting.
- [ ] Daydream Nation (Sonic Youth): the "Trilogy" medley title contains its sub-parts as bulleted wiki markup.
- [ ] Paul's Boutique (Beastie Boys): the "B-Boy Bouillabaisse" title contains its sections as bulleted wiki markup.
- [ ] Enter the Wu-Tang (36 Chambers) (Wu-Tang Clan): production roles for "Da Mystery of Chessboxin'" contain a leftover `{{' "}}` template.

### Check writer exceptions

These albums use one blanket writer credit for every track, but their Wikipedia "All songs written by …" line lists exceptions that the importer doesn't apply. Check the excepted tracks against the sleeve or Wikipedia and correct their `writer` / `credit`.

- [ ] Marquee Moon (Television): "Guiding Light" is by Tom Verlaine and Richard Lloyd.
- [ ] Remain in Light (Talking Heads): "Houses in Motion" and "The Overload" add Jerry Harrison.
- [ ] Sgt. Pepper's Lonely Hearts Club Band (The Beatles): "Within You Without You" is by George Harrison.
- [ ] Station to Station (David Bowie): "Wild Is the Wind" is by Ned Washington and Dimitri Tiomkin.
- [ ] After the Gold Rush (Neil Young): "except where noted"
- [ ] American Idiot (Green Day): "except where noted" (lyrics)
- [ ] Electric Ladyland (The Jimi Hendrix Experience): "except where noted"
- [ ] The Beatles (White Album) (The Beatles): "except where noted"
- [ ] The Modern Lovers (The Modern Lovers): "except where noted"
- [ ] Pure Heroine (Lorde): "except where noted"
- [ ] Enter the Wu-Tang (36 Chambers) (Wu-Tang Clan): "except where noted"
- [ ] Importer: teach `scripts/bordawax_import/wikipedia.py` to apply the "except …" clause, then re-check all `wikipedia` track files for regressions.

### Fill in missing writers

- [ ] Aquemini (Outkast): track 14
- [ ] Confessions (Usher): tracks 1, 4, 8
- [ ] Get Rich or Die Tryin' (50 Cent): track 1 ("Intro")
- [ ] Live at the Apollo (James Brown): tracks 1–8
- [ ] My Life in the Bush of Ghosts (Brian Eno & David Byrne): tracks 1–11
- [ ] Never Mind the Bollocks, Here's the Sex Pistols (Sex Pistols): tracks 3–13, 16
- [ ] Off the Wall (Michael Jackson): tracks 1, 4, 8, 9
- [ ] Stankonia (Outkast): tracks 3, 7, 9, 13, 16, 19, 23
- [ ] Take Care (Drake): tracks 19, 20
- [ ] The Marshall Mathers LP (Eminem): tracks 1, 4, 6, 12
- [ ] The Wall (Pink Floyd): tracks 1–8, 10–18, 20, 21, 23, 24, 26
- [ ] There's a Riot Goin' On (Sly and the Family Stone): tracks 1–12

### Fill in missing durations

- [ ] After the Gold Rush (Neil Young): track 6
- [ ] Take Care (Drake): tracks 19, 20
- [ ] The Modern Lovers (The Modern Lovers): tracks 5, 11

### Add personnel

- [ ] Body Talk (Robyn)
- [ ] Cross (Justice)
- [ ] Exodus (Bob Marley and the Wailers)
- [ ] Star Time (James Brown)
- [ ] The Libertines (The Libertines)
- [ ] Untrue (Burial)
- [ ] Up the Bracket (The Libertines)
- [ ] Voodoo (D'Angelo)