export const DATA_PATHS = {
  albums: "./data/albums.json",
  lists: "./data/lists.json",
};

export const OLD_ART_CACHE_KEY = "top100_album_art_cache_v1";
export const ART_CACHE_KEY = "top100_album_art_cache_v2";

export const LIST_KEYS = ["apple", "rs", "cos", "nme"];

export const LIST_META = {
  apple: {
    name: "Apple Music 100",
    badge: "Apple Music",
    color: "bg-[#fa2d48]/15 text-[#fa2d48]",
  },
  rs: {
    name: "Rolling Stone 100",
    badge: "Rolling Stone",
    color: "bg-amber-500/15 text-amber-400",
  },
  cos: {
    name: "Consequence 100",
    badge: "Consequence",
    color: "bg-cyan-500/15 text-cyan-400",
  },
  nme: {
    name: "NME Top 100 (2013)",
    badge: "NME 2013",
    color: "bg-violet-500/15 text-violet-400",
  },
  consensus: {
    name: "Unified Consensus",
    badge: "All 4 Lists",
    color: "bg-emerald-500/15 text-emerald-400",
  },
};

export const WEIGHT_PRESETS = {
  equal: { am: 1.0, rs: 1.0, cos: 1.0, nme: 1.0 },
  classic: { am: 0.6, rs: 1.6, cos: 1.1, nme: 1.0 },
  modern: { am: 1.8, rs: 0.9, cos: 0.8, nme: 0.7 },
  ukindie: { am: 0.5, rs: 0.8, cos: 1.3, nme: 1.8 },
};

export const GENRE_STYLES = {
  "Hip-Hop": {
    gradient: "from-amber-500 to-orange-700",
    pill: "bg-amber-500/15 text-amber-300 border border-amber-500/30",
  },
  "R&B/Soul": {
    gradient: "from-rose-500 to-purple-700",
    pill: "bg-rose-500/15 text-rose-300 border border-rose-500/30",
  },
  Rock: {
    gradient: "from-red-600 to-zinc-800",
    pill: "bg-red-500/15 text-red-300 border border-red-500/30",
  },
  Pop: {
    gradient: "from-pink-500 to-fuchsia-700",
    pill: "bg-pink-500/15 text-pink-300 border border-pink-500/30",
  },
  Alternative: {
    gradient: "from-indigo-500 to-slate-800",
    pill: "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30",
  },
  Electronic: {
    gradient: "from-cyan-500 to-blue-700",
    pill: "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30",
  },
  Jazz: {
    gradient: "from-emerald-500 to-teal-800",
    pill: "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30",
  },
  Folk: {
    gradient: "from-lime-500 to-emerald-800",
    pill: "bg-lime-500/15 text-lime-300 border border-lime-500/30",
  },
  Reggae: {
    gradient: "from-yellow-500 to-green-700",
    pill: "bg-yellow-500/15 text-yellow-300 border border-yellow-500/30",
  },
  Metal: {
    gradient: "from-zinc-500 to-neutral-900",
    pill: "bg-zinc-500/20 text-zinc-200 border border-zinc-500/30",
  },
  Latin: {
    gradient: "from-orange-500 to-rose-700",
    pill: "bg-orange-500/15 text-orange-300 border border-orange-500/30",
  },
  Country: {
    gradient: "from-amber-400 to-yellow-700",
    pill: "bg-amber-400/15 text-amber-200 border border-amber-400/30",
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