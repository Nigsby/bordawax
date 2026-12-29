# bordawax

A personal Top 100 Albums archive and listening log published at **[bordawax.com](https://bordawax.com/)**.

## Overview

`bordawax` ranks the 100 greatest albums of all time by combining five all-time lists (Apple Music, Rolling Stone, Consequence, NME, and the BBC Radio 2 listeners' vote) with a weighted Borda count, plus a Community ranking built from signed-in readers' own lists.

It runs on Cloudflare: the archive is static files served by Workers Static Assets, and a Worker in `src/` provides the API (accounts, lists, comments, admin), server-rendered album and list pages for search engines, and the generated sitemap. Data lives in a D1 database (`bordawax`). Changes pushed to `main` on `origin` deploy automatically.

## Repository Structure

```
bordawax/
├── index.html            # Archive entry point and page layout
├── privacy.html          # Privacy policy (served at /privacy)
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
├── src/                  # Worker (not publicly served)
│   ├── worker.js         # Entry: /api/*, /album/*, /list/*, /sitemap.xml; hourly cron
│   ├── routes.js         # API routes: lists, submissions, community, admin, import queue
│   ├── auth.js           # OAuth, email + password, sessions, account linking
│   ├── comments.js       # Public comments and moderation
│   ├── community.js      # Community ranking (Borda count over counted lists)
│   ├── imports.js        # Import jobs: admin API and the queue consumer
│   ├── importer/         # Wikipedia, cover and validation code for imports
│   ├── catalog-db.js     # Catalogue reads from D1 (static-file fallback)
│   ├── backup.js         # Nightly catalogue backup to R2
│   ├── indexnow.js       # IndexNow submissions to Bing and other search engines
│   └── pages/            # Server-rendered pages: album.js, list.js, sitemap.js, catalog.js, html.js
├── migrations/           # D1 schema migrations (0001–0006)
├── scripts/              # List importer, catalogue restore, Apple ID backfill, IndexNow submitter (not publicly served)
├── tests/                # node --test suites (consensus, community, auth, comments, pages, importer)
├── robots.txt, site.webmanifest, favicon.ico, apple-touch-icon.png
├── <IndexNow key>.txt, BingSiteAuth.xml, google<id>.html   # search engine verification files
├── wrangler.jsonc        # Cloudflare Worker config (bindings, routes, cron)
├── .assetsignore         # Files excluded from the deployed site
└── README.md
```

## Data Model

- **Slugs** are the shared key across the project, formatted as `<title>-<artist>` (e.g. `blue-joni-mitchell`).
- **`albums.json`** holds the catalog under an `albums` object keyed by slug.
- **`lists.json`** holds source rankings under a `lists` object; the consensus ranking is calculated from these with a weighted Borda count.
- **`data/tracks/<slug>.json`** holds `slug`, `source`, and a `tracks` array (`number`, `title`, `duration`, `writer`, `credit`).
- **`assets/covers/<slug>.(jpg|png)`** provides local cover art; albums without a local cover fall back to an iTunes lookup cached in `localStorage`.
- **The catalogue of record is now D1**: the `albums` table (details, `tracks_json`, `personnel_json`, `track_source`, `cover_key`, `hidden`) and covers in the R2 bucket `bordawax-covers`, served at `/media/covers/<hash>.<ext>`. The archive reads `/api/catalog` and `/api/albums/<slug>/details`, falling back to the static files above (kept as a backup and for static previews) when the API isn't available. The Worker also falls back to the static files while the `albums` table is empty.
- **Thumbnails**: each album also has a 250 px JPEG thumbnail (`thumb_key`, same R2 bucket), used by the archive grid and tables, My Lists, list pages and album links; the pop-up and album page use the full cover. Imports fetch the thumbnail from the cover's source (iTunes artwork size, Wikimedia `250px-` thumbnail).

### Adding albums

Readers suggest albums from their lists; an admin approves them on **Admin → Submissions** (setting slug, genre, label and note). Approval queues an import straight away (queue `bordawax-imports`, consumer in `src/imports.js`), which:

1. finds the cover (iTunes, then the Wikipedia infobox) and stores it in R2 under a content-hashed key;
2. extracts the original-edition tracklist, writers and personnel from Wikipedia (`src/importer/`);
3. validates the result (errors fail the job, warnings are shown but don't block). Besides the album details and cover, `fieldDefects` in `src/importer/validate.js` checks every track and personnel field for what bad parses used to leave behind: unbalanced brackets or quotes in writers and credits (`Moore, Gordon, Ranaldo, Shelley)`), production notes or sentences in writers (`produced by …`, `with additional writers noted`, a trailing full stop), leftover markup (`{{…}}`, braces, bullets, `&ndash;`), writer credits or notes inside titles, and non-`m:ss` lengths are errors; titles over 120 characters and square brackets in personnel are warnings;
4. writes the `albums` row, turns readers' pending list entries into the catalogue album, marks the submission imported and submits the new album page to IndexNow.

The album is live within a minute (catalogue caches last 60 s); no commit or deploy is needed. **Admin → Imports** shows each approved album's status (Waiting, Queued, Importing, Imported, Failed) with the error and warnings, and an **Import** / **Retry** button.

Pages the importer once got wrong are kept as offline test fixtures in `tests/fixtures/wikipedia-excerpts/`. To repair an album imported before a parser fix, edit it in **Admin → Albums** or re-import it.

### Adding a source list

Source lists live in `data/lists.json` (each `{ name, year, ranks: [slug, …] }`, ranked 1–100) with display settings in `LIST_META`, `LIST_KEYS` and `WEIGHT_PRESETS` in `js/config.js`. Every slug a list ranks must already be in the catalogue, so import a new list's missing albums first:

```sh
node scripts/import_list_albums.mjs to-import.json --dry-run          # plan and report only
node scripts/import_list_albums.mjs to-import.json                    # local D1 + R2
node scripts/import_list_albums.mjs to-import.json --remote           # production
```

`to-import.json` is `[{ title, artist, genre, label?, note, page? }]` (`page` forces a Wikipedia page when the search picks the wrong one). It runs the same importer and checks as Admin → Imports, retries when Wikipedia throttles, and never overwrites an album that is already there. Then deploy the `lists.json` change.

The BBC Radio 2 Top 100 Favourite Albums (a 2013 listeners' vote from Radio 2's most-played albums, one per artist, studio albums only; https://www.bbc.co.uk/radio2/vote/top-albums/) was added this way: 29 of its albums were already in the catalogue and 71 were imported. It counts at equal weight in the default consensus.

The Pitchfork Readers' list (the top 100 of "The 200 Best Albums of the Last 25 Years, According to Pitchfork Readers", published 15 October 2021 for Pitchfork's 25th anniversary and covering 1996–2021; https://pitchfork.com/features/lists-and-guides/peoples-list-25th-anniversary/) was added the same way: 33 of its albums were already in the catalogue and 67 were imported. Its page renders the list with JavaScript, so it was read from headless Chrome rather than the HTML. It counts at equal weight in the default consensus; `tests/fixtures/consensus-baseline-5lists.json` holds the scores from before it, and the consensus tests check that weighting it 0 gives them back.

## Album and list pages (SEO)

The Worker renders plain-HTML pages that search engines and link previews can read without JavaScript, using the archive's own ranking code (`js/data.js`) so ranks always match:

- `/album/<slug>`: cover, ranks on every list, consensus score, tracklist, personnel, latest comments, neighbours and more by the artist, with `MusicAlbum` structured data. Unknown slugs return a `noindex` 404.
- `/list/consensus`, `/list/apple-music`, `/list/rolling-stone`, `/list/consequence`, `/list/nme`, `/list/bbc-radio-2`, `/list/pitchfork-readers`: the full ranked list plus facts unique to it. `/list/community` is `noindex` until the Community ranking is published.
- **Browse pages** answer searches like "best albums of 1977", "best hip-hop albums" or "best Radiohead albums": `/best/<decade>` (`/best/1970s`), `/best/<year>`, `/best/<genre>` (`/best/hip-hop`, `/best/r-and-b-soul`) and `/artist/<artist>` (`/artist/radiohead`), each ranking its albums by consensus score, with an index at `/best`. A group only gets a page once it is big enough (`BROWSE_MIN` in `src/pages/catalog.js`: 5 albums for a decade or year, 8 for a genre, 3 for an artist), so pages appear by themselves as the catalogue grows; smaller ones are `noindex` 404s. Album pages link to theirs under "Explore more".
- **Blog** at `/blog` and `/blog/<slug>`: articles rendered by the Worker with `BlogPosting` structured data. To publish, add a module to `src/blog/` (one post per file: `slug`, `title`, `description` of at most 160 characters, `published` date, optional `image` album slug, and an HTML `body` of plain tags) and list it in `src/blog/index.js`; it appears on `/blog` and in the sitemap after the deploy. Check the post's links on the live site first (`tests/blog.test.js` checks list pages, but album, artist and browse links can only be checked against the live catalogue).
- `/sitemap.xml` is generated from the catalogue (homepage, privacy, list pages, browse pages, blog, every album).
- **IndexNow**: `node scripts/indexnow_submit.mjs` submits every sitemap URL (via Bing's endpoint) after bulk changes; new albums are submitted automatically when their import finishes. The key file is `1d6de466fc5876b0e6cc6c8efad89df8.txt` in the repo root.
- The archive links every album title to its page (a plain click still opens the pop-up), and `/#/album/<slug>` opens the archive with that album's pop-up.

### Track previews

Album pages and the pop-up show a ▶ button on each track that plays Apple's 30-second preview, and below the tracklist an embedded Apple Music album player (`embed.music.apple.com`), so listening stays on the site: everyone gets previews, and visitors signed in to Apple Music hear full tracks. There are no outbound "Listen on" links. Spotify's API no longer returns previews for new apps, so all audio comes from Apple.

- `GET /api/albums/:slug/previews` looks the album up with the iTunes lookup API (GB store, then US; cached for 24 hours) and matches previews to the tracklist by title, falling back to position. It returns `{appleUrl, spotifyUrl, previews}`, where `previews` has one URL or `null` per track.
- The Apple album is stored in `albums.apple_id` (migration `0007_apple_music.sql`). New imports record it from the matched cover; `node scripts/backfill_apple_ids.mjs [--remote] [--limit N] [--dry-run]` fills in existing albums and writes a report to `/tmp/bwp/apple-report.md`. Admins can correct it in Admin → Albums ("Apple Music album ID").
- Albums without an `apple_id` get no ▶ buttons and no player.

## Deployment

Pushing to `main` on `origin` deploys automatically via Cloudflare Workers Static Assets. Because `wrangler.jsonc` serves the repository root (`"directory": "."`), anything not listed in `.assetsignore` is publicly served. Add new non-site files (notes, scripts, OS files) there.

## Accounts and Sign-in

The Worker in `src/` (API under `/api/*`, D1 database `bordawax`) supports several sign-in methods per account:

- **Google** and **GitHub** OAuth (`src/auth.js`, one row per connected provider in `identities`). **Facebook** is implemented and configured but hidden from the sign-in panel (`PUBLIC_PROVIDERS` in `js/account.js`): Meta only allows public Facebook Login for apps connected to a verified business.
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
- **Imports**: approved albums with their import status, errors and warnings; **Import** / **Retry**.
- **Albums**: every catalogue album, hidden ones included (`#/admin/albums`, search `#/admin/albums/q/<query>`, 50 per page). The editor (`#/admin/albums/<slug>`) changes title, artist, year, genre, label, note and the "Hand-checked (canonical)" flag; replaces the cover by upload or https URL (JPEG/PNG, at least 300 px, max 8 MB; iTunes and Wikimedia URLs bring their own 250 px thumbnail, otherwise the browser makes one and uploads it); edits, reorders, adds and removes tracks (renumbered automatically) and personnel. Albums ranked on a source list in `data/lists.json` can't be hidden or deleted; albums on user lists or with comments can't be deleted (hide them instead). The slug never changes. Every change is logged in `album_edits` with the full previous row (so a deleted album can be recreated) and shows on the site straight away in that isolate, within a minute elsewhere; saved edits are sent to IndexNow. API: `src/album-admin.js` (`/api/admin/albums[/<slug>[/cover|/thumb|/hide|/unhide]]`).
- **Comments**: recent or reported (`#/admin/comments/reported`); remove with a reason, restore, or keep (mark reviewed).
- **Users**: search by handle or name (`#/admin/users/<query>`), see comment counts and recent comments, block or unblock commenting.


When an admin signs in, the account button and the Admin menu item show a red count of what's waiting: album suggestions awaiting approval and reported comments not yet reviewed (deleting or restoring a comment reviews it; a new report after that counts again). The Submissions and Comments tabs show their own counts, the first sign-in of a session also says so in a message, and the counts update as items are dealt with (`GET /api/admin/attention`).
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

`0004_catalog.sql` only adds the `albums` and `import_jobs` tables, so it is safe to apply before the deploy. (The static catalogue was copied into them once; to refill an empty table, restore a nightly backup with `node scripts/restore_catalog.mjs`.)

`0007_apple_music.sql` adds the nullable `albums.apple_id` column for track previews; apply it, then run `node scripts/backfill_apple_ids.mjs --remote`.

### Analytics

Cloudflare Web Analytics (cookie-free; dashboard: Analytics & Logs → Web Analytics) is on with **automatic setup**: Cloudflare injects its beacon into every HTML page at the edge, including the Worker's album and list pages, and the beacon reports to `/cdn-cgi/rum` on the site itself. There is no snippet in the code. Keep HTML responses free of `Cache-Control: no-transform`, which stops the injection, and if a Content Security Policy is ever added, allow `https://static.cloudflareinsights.com` in `script-src`. The privacy page describes it.

### Catalogue backups

Every night at 03:30 UTC (second cron in `wrangler.jsonc`, `src/backup.js`) the Worker writes every `albums` row, hidden ones included, as gzipped JSON to the R2 bucket at `backups/catalog/<YYYY-MM-DD>.json.gz`, keeping 30 days. Covers need no copy: their keys are content-hashed and never overwritten. Backups are not publicly served. To restore (upserts the backed-up rows; albums added since are left alone):

```sh
npx wrangler d1 time-travel info bordawax                         # note a bookmark first
node scripts/restore_catalog.mjs 2026-12-25 --remote              # writes the SQL to review
node scripts/restore_catalog.mjs 2026-12-25 --remote --apply      # runs it
```

D1 Time Travel (any minute in the last 30 days, whole database) remains the first choice for undoing a recent mistake; the backups cover the catalogue on its own and outlive Time Travel's window only if you copy them elsewhere.

`0006_album_edits.sql` adds the `album_edits` audit table (Admin → Albums). It's additive (nothing existing changes), so it's safe to apply any time before the deploy; that deploy needs it, because every album edit writes to it: `npm run db:migrate:remote` first, then deploy.

`0005_cover_thumbs.sql` adds `albums.thumb_key`. Apply it **before** the deploy that ships it (the new code reads the column).

`0003_comments.sql` only adds the `comments` and `comment_reports` tables and the `users.comments_blocked` column, so it is safe to apply before the deploy that ships comments (the current code ignores them).

## Local Workflow

This repository uses a personal SSH alias (`github-personal`) to keep personal commits and credentials separate from work accounts. The `origin` remote is `git@github-personal:Nigsby/bordawax.git`.

To run the full site locally (API, sign-in, album and list pages) use the Worker dev server with a local D1 database:

```sh
npm install
npm run db:migrate:local
npx wrangler dev            # http://localhost:8787 ; DEV_LOGIN=1 in .dev.vars enables a localhost-only dev sign-in
```

A plain static server (for example `npx serve .`) still previews the archive itself; account features hide themselves when the API isn't available.

Styles come from `styles/main.css` and a prebuilt Tailwind file, `styles/tailwind.css` (Tailwind 3, default theme; configured in `tailwind.config.cjs`, which also safelists the class names `js/ui.js` builds at runtime). After adding or changing Tailwind classes anywhere in `index.html`, `privacy.html`, `js/` or `src/`, rebuild it and commit the result; `npm test` fails while it is stale:

```sh
npm run build:css
```

Tests:

```sh
npm test    # Worker, importer, ranking, pages (node --test)
```

## To Do

All 195 albums in `albums.json` have a track file in `data/tracks/`. 17 are hand-checked (`"source": "canonical"`); the other 178 were imported from Wikipedia (`"source": "wikipedia"`) and still need review.

### Catalogue in the database

- [x] Move album details, tracks and covers into D1 and R2, with an **Import** button on the Admin page replacing the local importer (no commit or deploy per album).
- [x] Admin Albums tab: edit details, replace covers, fix tracks; hide or delete albums.
- [x] Nightly catalogue backup to R2.
- [ ] Retire the static catalogue files and the Python importer.

### Performance

- [x] Build the Tailwind CSS once instead of using the CDN script.
- [x] Serve small cover thumbnails in the grid and on list pages.

### Review imported track files

- [ ] Review the 178 `wikipedia` files (original edition tracklist, writers, personnel) and promote each to `canonical` once checked.

### Fix known data errors

- [x] Blue (Joni Mitchell): running order, "Carey", lengths and personnel corrected from the liner notes (fixed in Admin → Albums).
- [x] Daydream Nation (Sonic Youth): the "Trilogy" medley title contains its sub-parts as bulleted wiki markup (fixed in Admin → Albums and the bulk data fixes).
- [x] Paul's Boutique (Beastie Boys): the "B-Boy Bouillabaisse" title contains its sections as bulleted wiki markup (fixed in Admin → Albums).
- [x] Enter the Wu-Tang (36 Chambers) (Wu-Tang Clan): production roles for "Da Mystery of Chessboxin'" contain a leftover `{{' "}}` template (importer and data fixed).
- [x] Apply the reviewed data fixes to production (32 albums: stray brackets in credits, "produced by" writers, Pure Heroine's bonus tracks, template leftovers, personnel typos).
- [ ] Live at the Apollo (James Brown): track 7's medley title is over 120 characters, and the importer's page lookup finds a different album for it (Revolution of the Mind: Live at the Apollo, Volume III); check the page lookup before re-importing.
- [ ] Exile in Guyville (Liz Phair): Brad Wood's personnel roles are over the 300-character limit of the album editor; shorten them before editing the album in Admin → Albums.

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
- [ ] Importer: apply the "except …" clause to the writers of the tracks it names (`src/importer/wikipedia.js`), then re-check the `wikipedia` albums for regressions.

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