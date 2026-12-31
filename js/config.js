export const DATA_PATHS = {
  // The catalogue lives in D1 (served by the Worker); albums.json is the fallback for static previews.
  catalog: "/api/catalog",
  albums: "./data/albums.json",
  lists: "./data/lists.json",
};

export const OLD_ART_CACHE_KEY = "top100_album_art_cache_v1";
export const ART_CACHE_KEY = "top100_album_art_cache_v2";

/**
 * Source lists feeding the consensus, in display order. Add a key here (with a
 * LIST_META entry and lists.json data) to bring another list into every
 * calculation, tab, rank column and weight slider.
 */
export const LIST_KEYS = ["apple", "rs", "cos", "nme", "bbc", "pf"];

/**
 * Display metadata per list. `pill` is shared by the album-tile rank badges,
 * `tabActive` / `tabIdle` colour the list switcher tabs, `column` labels the
 * modal rank comparison and `hue` tints its heading and the weight slider.
 */
export const LIST_META = {
  apple: {
    name: "Apple Music 100",
    badge: "Apple Music",
    short: "AM",
    column: "Apple Music",
    hue: "rose",
    color: "bg-rose-500/15 text-rose-300",
    pill: "bg-rose-500/15 text-rose-300 border border-rose-500/25",
    tabActive: "border-rose-500/60 bg-rose-500/20 text-rose-100 shadow-lg shadow-rose-950/40",
    tabIdle: "border-transparent text-rose-300/80 hover:bg-rose-500/10 hover:text-rose-200",
  },
  rs: {
    name: "Rolling Stone 100",
    badge: "Rolling Stone",
    short: "RS",
    column: "Rolling Stone",
    hue: "amber",
    color: "bg-amber-500/15 text-amber-300",
    pill: "bg-amber-500/15 text-amber-300 border border-amber-500/25",
    tabActive: "border-amber-500/60 bg-amber-500/20 text-amber-100 shadow-lg shadow-amber-950/40",
    tabIdle: "border-transparent text-amber-300/80 hover:bg-amber-500/10 hover:text-amber-200",
  },
  cos: {
    name: "Consequence 100",
    badge: "Consequence",
    short: "CoS",
    column: "Consequence",
    hue: "cyan",
    color: "bg-cyan-500/15 text-cyan-300",
    pill: "bg-cyan-500/15 text-cyan-300 border border-cyan-500/25",
    tabActive: "border-cyan-500/60 bg-cyan-500/20 text-cyan-100 shadow-lg shadow-cyan-950/40",
    tabIdle: "border-transparent text-cyan-300/80 hover:bg-cyan-500/10 hover:text-cyan-200",
  },
  nme: {
    name: "NME Top 100",
    badge: "NME",
    short: "NME",
    column: "NME",
    hue: "violet",
    color: "bg-violet-500/15 text-violet-300",
    pill: "bg-violet-500/15 text-violet-300 border border-violet-500/25",
    tabActive: "border-violet-500/60 bg-violet-500/20 text-violet-100 shadow-lg shadow-violet-950/40",
    tabIdle: "border-transparent text-violet-300/80 hover:bg-violet-500/10 hover:text-violet-200",
  },
  bbc: {
    name: "BBC Radio 2 Top 100",
    badge: "BBC Radio 2",
    short: "BBC R2",
    column: "BBC Radio 2",
    hue: "lime",
    color: "bg-lime-500/15 text-lime-300",
    pill: "bg-lime-500/15 text-lime-300 border border-lime-500/25",
    tabActive: "border-lime-500/60 bg-lime-500/20 text-lime-100 shadow-lg shadow-lime-950/40",
    tabIdle: "border-transparent text-lime-300/80 hover:bg-lime-500/10 hover:text-lime-200",
  },
  pf: {
    name: "Pitchfork Readers' Top 100",
    badge: "Pitchfork Readers",
    short: "P4K",
    column: "Pitchfork Readers",
    hue: "sky",
    color: "bg-sky-500/15 text-sky-300",
    pill: "bg-sky-500/15 text-sky-300 border border-sky-500/25",
    tabActive: "border-sky-500/60 bg-sky-500/20 text-sky-100 shadow-lg shadow-sky-950/40",
    tabIdle: "border-transparent text-sky-300/80 hover:bg-sky-500/10 hover:text-sky-200",
  },
  // Bordawax users' counted lists (added to LIST_KEYS at load time once published).
  community: {
    name: "Bordawax Community",
    badge: "Community",
    short: "COM",
    column: "Community",
    hue: "fuchsia",
    color: "bg-fuchsia-500/15 text-fuchsia-300",
    pill: "bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/25",
    tabActive: "border-fuchsia-500/60 bg-fuchsia-500/20 text-fuchsia-100 shadow-lg shadow-fuchsia-950/40",
    tabIdle: "border-transparent text-fuchsia-300/80 hover:bg-fuchsia-500/10 hover:text-fuchsia-200",
  },
  consensus: {
    name: "Unified Consensus",
    badge: "All Lists",
    hue: "emerald",
    short: "All",
    color: "bg-emerald-500/15 text-emerald-300",
    pill: "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25",
    tabActive: "border-emerald-500/60 bg-emerald-500/20 text-emerald-100 shadow-lg shadow-emerald-950/40",
    tabIdle: "border-transparent text-emerald-300/80 hover:bg-emerald-500/10 hover:text-emerald-200",
  },
};

export const WEIGHT_PRESETS = {
  equal: { apple: 1.0, rs: 1.0, cos: 1.0, nme: 1.0, bbc: 1.0, pf: 1.0 },
  classic: { apple: 0.6, rs: 1.6, cos: 1.1, nme: 1.0, bbc: 1.2, pf: 0.4 },
  modern: { apple: 1.8, rs: 0.9, cos: 0.8, nme: 0.7, bbc: 0.6, pf: 1.6 },
  ukindie: { apple: 0.5, rs: 0.8, cos: 1.3, nme: 1.8, bbc: 0.8, pf: 1.2 },
};

/**
 * Adds an optional list (e.g. "community") to LIST_KEYS. Must run before
 * loadCatalog() and buildListControls() so every entry and control includes it.
 * @param {string} key
 * @returns {void}
 */
export function enableList(key) {
  if (LIST_META[key] && !LIST_KEYS.includes(key)) LIST_KEYS.push(key);
}

/**
 * Returns a weight of 1.0× for every list in LIST_KEYS, overlaid with any
 * provided values (lists missing from a preset default to 1.0×).
 * @param {Record<string, number>} [overrides]
 * @returns {Record<string, number>}
 */
export function defaultWeights(overrides = {}) {
  return Object.fromEntries(LIST_KEYS.map((key) => [key, Number(overrides[key] ?? 1)]));
}

// One hue per genre, spread round the colour wheel so no two genres look alike
// (Metal is steel-grey slate, distinct from the plain zinc used when there's no genre).
export const GENRE_STYLES = {
  "Hip-Hop": {
    gradient: "from-orange-500 to-orange-800",
    pill: "bg-orange-500/15 text-orange-300 border border-orange-500/30",
  },
  "R&B/Soul": {
    gradient: "from-purple-500 to-purple-800",
    pill: "bg-purple-500/15 text-purple-300 border border-purple-500/30",
  },
  Rock: {
    gradient: "from-red-500 to-red-800",
    pill: "bg-red-500/15 text-red-300 border border-red-500/30",
  },
  Pop: {
    gradient: "from-pink-500 to-pink-800",
    pill: "bg-pink-500/15 text-pink-300 border border-pink-500/30",
  },
  Alternative: {
    gradient: "from-indigo-500 to-indigo-800",
    pill: "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30",
  },
  Electronic: {
    gradient: "from-sky-500 to-sky-800",
    pill: "bg-sky-500/15 text-sky-300 border border-sky-500/30",
  },
  Jazz: {
    gradient: "from-teal-500 to-teal-800",
    pill: "bg-teal-500/15 text-teal-300 border border-teal-500/30",
  },
  Folk: {
    gradient: "from-lime-500 to-lime-800",
    pill: "bg-lime-500/15 text-lime-300 border border-lime-500/30",
  },
  Reggae: {
    gradient: "from-green-500 to-green-800",
    pill: "bg-green-500/15 text-green-300 border border-green-500/30",
  },
  Metal: {
    gradient: "from-slate-500 to-slate-800",
    pill: "bg-slate-500/15 text-slate-300 border border-slate-500/30",
  },
  Latin: {
    gradient: "from-fuchsia-500 to-fuchsia-800",
    pill: "bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/30",
  },
  Country: {
    gradient: "from-yellow-500 to-yellow-800",
    pill: "bg-yellow-500/15 text-yellow-300 border border-yellow-500/30",
  },
};

export const DECADES = [
  "1950s",
  "1960s",
  "1970s",
  "1980s",
  "1990s",
  "2000s",
  "2010s",
  "2020s",
];

export const normKey = (value = "") =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

export const getGenreStyle = (genre) =>
  GENRE_STYLES[genre] || {
    gradient: "from-zinc-500 to-zinc-800",
    pill: "bg-zinc-500/15 text-zinc-300 border border-zinc-500/30",
  };

export const getDecade = (year) => `${Math.floor(Number(year) / 10) * 10}s`;

export function getInitials(title, artist) {
  const words = (title || artist || "A")
    .replace(/[^a-zA-Z0-9\s]/g, "")
    .trim()
    .split(/\s+/);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || "A").slice(0, 2).toUpperCase();
}