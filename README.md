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
│   ├── account.js        # Sign-in, My Lists, public lists, account page, admin area (hash router)
│   ├── comments.js       # Album modal comments thread, composer and private notes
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

## Accounts and Sign-in

The Worker in `src/` (API under `/api/*`, D1 database `bordawax`) supports several sign-in methods per account:

- **Google**, **GitHub** and **Facebook** OAuth (`src/auth.js`, one row per connected provider in `identities`).
- **Email + password** (`src/password.js`): PBKDF2-SHA256 (100,000 iterations, the Workers maximum) over an HMAC of the password with the `PASSWORD_PEPPER` secret. Sign-up creates no account until the emailed link is opened and the password re-entered.
- One account per verified email. Google/GitHub verified emails link automatically to an existing account; Facebook emails are never trusted for linking (connect Facebook from **Account** instead).
- Users connect/disconnect providers, set or change a password, and delete their account (`#/account`).
- Sign-in endpoints are rate limited by the `AUTH_LIMITER` binding (10 per minute per IP and per email/token, per Cloudflare location).

### Comments

Signed-in users can post public, plain-text comments (1–1000 characters) on any catalogue album from the album modal (`src/comments.js`, `js/comments.js`). Bodies are never interpreted as HTML and always rendered escaped.

- Authors delete their own comments (soft delete). Anyone signed in can report a comment once; at 3 reports it is hidden from the public until an admin reviews it. An admin restore marks it reviewed, so further reports no longer hide it.
- Posting is limited to 5 per minute per user (`COMMENT_LIMITER` binding) and 30 per user per 24 hours (checked in D1, including deleted comments).
- Deleting an account deletes the user's comments and reports (`ON DELETE CASCADE`).
- Pre-account comments saved in `localStorage` (`bordawax_comments`) are never uploaded automatically. The modal shows them as a private note with **Post publicly** (prefills the composer) and **Delete**.

### Admin area

Admins (`users.is_admin = 1`) get **Admin** in the account menu, `#/admin/<tab>`:

- **Submissions**: approve or reject suggested albums; rebuild the Community ranking.
- **Imports**: approved submissions waiting for `scripts/import_albums.py`, with the commands to run locally.
- **Comments**: recent or reported (`#/admin/comments/reported`); remove with a reason, restore, or keep (mark reviewed).
- **Users**: search by handle or name (`#/admin/users/<query>`), see comment counts and recent comments, block or unblock commenting.

### Secrets

Set each with `npx wrangler secret put <NAME>` (local values go in `.dev.vars`; see `.dev.vars.example`):

| Secret | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth app |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app |
| `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` | Meta app ID and app secret |
| `PASSWORD_PEPPER` | Mixed into every password hash (`openssl rand -base64 32`). **Never change or lose it**: every stored password would stop working. Password sign-in returns 503 while unset. |
| `ADMIN_IMPORT_TOKEN`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | Import script and Turnstile (Turnstile also protects sign-up when set) |

### Email (Cloudflare Email Service)

Confirmation and reset emails are sent from `noreply@bordawax.com` through the `EMAIL` `send_email` binding. Onboard `bordawax.com` for sending in the Cloudflare dashboard (Email Service → Email Sending) and add the DNS records it asks for before deploying. With `DEV_LOGIN=1` on localhost, emails are printed to the `wrangler dev` log (`[email] to=... link=...`) instead of sent.

### Meta (Facebook) app

In the Meta developer dashboard, add the *Facebook Login* product and set:

- Valid OAuth Redirect URI: `https://bordawax.com/api/auth/facebook/callback`
- Data deletion instructions URL: `https://bordawax.com/privacy#delete`
- Privacy policy URL: `https://bordawax.com/privacy`
- Permissions: `public_profile`, `email`

### Database migrations

```sh
npm run db:migrate:local    # wrangler d1 migrations apply bordawax --local
npm run db:migrate:remote   # production: note a Time Travel bookmark first (wrangler d1 time-travel info bordawax)
```

`0002_identities_passwords.sql` rebuilds `users` and its child tables without triggering `ON DELETE CASCADE` (see the comments in the file). The new Worker code needs it applied, and the old code does not work against the new schema, so apply it immediately before the deploy that ships it.

`0003_comments.sql` only adds the `comments` and `comment_reports` tables and the `users.comments_blocked` column, so it is safe to apply before the deploy that ships comments (the current code ignores them).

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