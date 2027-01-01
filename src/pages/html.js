/**
 * @fileoverview Small helpers for server-rendered pages: HTML escaping and the
 * shared page shell (head tags, header, footer) used by album pages.
 */

export const SITE_ORIGIN = "https://bordawax.com";

/**
 * Escapes text for HTML element content and quoted attribute values.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Serialises structured data for a <script type="application/ld+json"> block.
 * "<" is escaped so no value can close the script element early.
 * @param {object} data
 * @returns {string}
 */
export function jsonLd(data) {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

/**
 * Shortens text to at most max characters on a word boundary, adding an ellipsis.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function truncate(text, max) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

/**
 * Converts a "m:ss" or "h:mm:ss" track length to an ISO 8601 duration ("PT4M20S").
 * @param {string} length
 * @returns {string | null}
 */
export function isoDuration(length) {
  const parts = String(length || "").trim().split(":").map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts];
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${s || (!h && !m) ? `${s}S` : ""}`;
}

/**
 * Wraps page content in the site shell: head tags, sticky header and footer.
 * @param {{ title: string, description: string, canonical: string, image?: string,
 *   imageAlt?: string, ogType?: string, structuredData?: object[], noindex?: boolean, body: string }} page
 * @returns {string}
 */
/** Line icons for the header links (24-pixel grid, stroked like the other header icons). */
export const HEADER_ICONS = {
  top100:
    '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  quiz: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  blog: '<path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2M18 14h-8M15 18h-5M10 6h8v4h-8V6Z"/>',
  search: '<circle cx="11" cy="11" r="7.5"></circle><path d="m20.5 20.5-4.2-4.2"></path>',
  lists: '<path d="M3 6h12M3 12h12M3 18h8M18 15v6M15 18h6"></path>',
  info: '<circle cx="12" cy="12" r="9"></circle><path d="M12 11v5.5M12 7.6v.01"></path>',
};
const icon = (name) =>
  `<svg class="h-[18px] w-[18px] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HEADER_ICONS[name]}</svg>`;

/**
 * The site header, the same as the homepage's (index.html): Top 100, Quiz and Blog links
 * (icon and label; icon only under 400 px), search, the My Lists count, how it works and the
 * account menu. js/header.js fills in the account menu and the count on these pages; search
 * and "how it works" open the homepage at that spot.
 * @param {"top100" | "quiz" | "blog"} [current] the section this page belongs to
 */
export function siteHeader(current) {
  const link = (key, href, label) =>
    `<a href="${href}" class="header-pill${current === key ? " is-current" : ""}"${current === key ? ' aria-current="page"' : ""}>${icon(key)}<span class="text-xs font-semibold max-[400px]:sr-only">${label}</span></a>`;
  return `<header class="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#09090b]/85 backdrop-blur-xl">
    <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
      <a href="/" class="flex items-center gap-3">
        <img src="/assets/logo-mark.jpg" alt="Bordawax" width="40" height="40" class="h-10 w-10 shrink-0 rounded-xl shadow-lg shadow-black/50 ring-1 ring-white/10" />
        <span>
          <span class="block text-base font-extrabold tracking-tight text-white sm:text-lg">BORDAWAX</span>
          <span class="block text-[11px] font-medium uppercase tracking-wider text-zinc-400">Six great-album lists, one consensus</span>
        </span>
      </a>
      <div class="ml-auto flex items-center gap-1.5">
        <nav aria-label="Quick actions" class="flex items-center gap-1">
          ${link("top100", "/", "Top 100")}
          ${link("quiz", "/quiz", "Quiz")}
          ${link("blog", "/blog", "Blog")}
          <a href="/?find=1" class="header-icon" aria-label="Search albums" title="Search albums">${icon("search")}</a>
          <a id="myListsBtn" href="/#/my-lists" class="header-pill" title="My Lists">
            <span class="sr-only">My Lists:</span>${icon("lists")}<span id="myListsCount" class="list-count is-empty">0 Lists</span>
          </a>
          <a href="/?how=1" class="header-icon" aria-label="How the ranking works" title="How the ranking works">${icon("info")}</a>
        </nav>
        <div id="accountArea" class="relative ml-1 flex items-center gap-2"></div>
      </div>
    </div>
  </header>
  <script type="module" src="/js/header.js"></script>`;
}

export function pageShell(page) {
  const image = page.image || `${SITE_ORIGIN}/assets/og-image.jpg`;
  const meta = [
    `<title>${escapeHtml(page.title)}</title>`,
    `<meta name="description" content="${escapeHtml(page.description)}" />`,
    page.noindex ? `<meta name="robots" content="noindex" />` : `<link rel="canonical" href="${escapeHtml(page.canonical)}" />`,
    `<meta property="og:type" content="${escapeHtml(page.ogType || "website")}" />`,
    `<meta property="og:site_name" content="Bordawax" />`,
    `<meta property="og:url" content="${escapeHtml(page.canonical)}" />`,
    `<meta property="og:title" content="${escapeHtml(page.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(page.description)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(page.imageAlt || "Bordawax")}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(page.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    ...(page.structuredData || []).map(jsonLd),
  ].join("\n  ");

  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${meta}
  <meta name="theme-color" content="#09090b" />
  <link rel="icon" href="/favicon.ico" sizes="48x48" />
  <link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="manifest" href="/site.webmanifest" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/styles/main.css" />
  <link rel="stylesheet" href="/styles/tailwind.css" />
</head>
<body class="min-h-screen antialiased selection:bg-[#d91c37] selection:text-white">
  ${siteHeader(page.current)}
  <main class="mx-auto max-w-5xl px-4 py-6 sm:px-6">
${page.body}
  </main>
  <footer class="mt-12 border-t border-zinc-800/80 bg-[#09090b] py-8">
    <div class="mx-auto flex max-w-5xl flex-col items-center justify-between gap-2 px-4 text-xs text-zinc-500 sm:flex-row sm:px-6">
      <p>Bordawax &middot; The Consensus Top 100 Albums of All Time</p>
      <p><a href="/list/consensus" class="underline hover:text-zinc-300">Top 100</a> &middot; <a href="/list/apple-music" class="underline hover:text-zinc-300">Apple Music</a> &middot; <a href="/list/rolling-stone" class="underline hover:text-zinc-300">Rolling Stone</a> &middot; <a href="/list/consequence" class="underline hover:text-zinc-300">Consequence</a> &middot; <a href="/list/nme" class="underline hover:text-zinc-300">NME</a> &middot; <a href="/list/bbc-radio-2" class="underline hover:text-zinc-300">BBC Radio 2</a> &middot; <a href="/list/pitchfork-readers" class="underline hover:text-zinc-300">Pitchfork Readers</a> &middot; <a href="/best" class="underline hover:text-zinc-300">Browse</a> &middot; <a href="/blog" class="underline hover:text-zinc-300">Blog</a> &middot; <a href="/quiz" class="underline hover:text-zinc-300">Daily quiz</a> &middot; <a href="/privacy" class="underline hover:text-zinc-300">Privacy</a></p>
    </div>
  </footer>
</body>
</html>
`;
}
