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
│   ├── data.js           # Catalog loading, weighted Borda consensus, filter/sort, JSON/CSV export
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