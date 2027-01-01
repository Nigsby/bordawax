/**
 * @fileoverview Tabs on album pages (src/pages/album.js): Tracks, Credits, Rankings and Comments.
 * The panels are all in the page, one after another, until this runs; then one shows at a time.
 * Keyboard: Left/Right move between tabs, Home/End jump to the first/last (WAI-ARIA tabs pattern).
 * A link to #tracks, #credits, #rankings or #comments opens that tab.
 */

const root = document.querySelector("[data-album-tabs]");

if (root) {
  const tablist = root.querySelector("[data-tablist]");
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));

  /** Shows one panel; `focus` moves keyboard focus to its tab (arrow keys), `scroll` brings it into view (links). */
  const select = (index, { focus = false, scroll = false } = {}) => {
    tabs.forEach((tab, i) => {
      const on = i === index;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
    });
    if (focus) tabs[index].focus();
    if (scroll) root.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  };
  const indexOf = (id) => panels.findIndex((p) => p.id === id);

  // The tab bar replaces each panel's own heading (kept for screen readers and search engines).
  tablist.classList.remove("hidden");
  tablist.classList.add("flex");
  root.querySelectorAll("[data-panel-heading]").forEach((h) => h.classList.add("sr-only"));
  root.classList.add("has-tabs");

  const fromHash = indexOf(location.hash.slice(1));
  select(fromHash >= 0 ? fromHash : 0, { scroll: fromHash >= 0 });

  tabs.forEach((tab, i) => tab.addEventListener("click", () => select(i)));
  tablist.addEventListener("keydown", (e) => {
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    select((next + tabs.length) % tabs.length, { focus: true });
  });

  // "See each list" and other links to a tab on this page.
  document.querySelectorAll("[data-tab-link]").forEach((link) =>
    link.addEventListener("click", (e) => {
      const i = indexOf(new URL(link.href).hash.slice(1));
      if (i < 0) return;
      e.preventDefault();
      history.replaceState(null, "", `#${panels[i].id}`);
      select(i, { scroll: true });
      tabs[i].focus({ preventScroll: true });
    })
  );
  window.addEventListener("hashchange", () => {
    const i = indexOf(location.hash.slice(1));
    if (i >= 0) select(i, { scroll: true });
  });
}
