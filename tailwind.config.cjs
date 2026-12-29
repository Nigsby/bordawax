/**
 * Tailwind build for the archive, the Worker-rendered pages and privacy.html
 * (npm run build:css -> styles/tailwind.css). Default theme, as the CDN script used.
 */
const hues = ["rose", "amber", "cyan", "violet", "lime", "sky", "fuchsia", "emerald"];

module.exports = {
  content: ["./index.html", "./privacy.html", "./js/**/*.js", "./src/**/*.js"],
  theme: {
    extend: {
      colors: {
        // Tailwind's zinc-500 (#71717a) is under 4.5:1 on the dark backgrounds (WCAG AA for
        // small text); this lighter grey passes on all of them and stays darker than zinc-400.
        zinc: { 500: "#909099" },
      },
    },
  },
  // Class names built at runtime in js/ui.js (list colours from LIST_META, grid columns per list count).
  safelist: [
    ...hues.flatMap((h) => [`text-${h}-400`, `accent-${h}-400`]),
    ...[2, 3, 4, 5, 6, 7, 8].map((n) => `sm:grid-cols-${n}`),
  ],
};
