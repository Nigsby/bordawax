/**
 * @fileoverview DOM element references, rendering helpers, modals, and
 * notification utilities for the Top 100 Albums archive.
 */

import { DECADES, LIST_KEYS, LIST_META, getDecade, getGenreStyle, getInitials } from "./config.js";
import {
  CATALOG,
  ALL_CATALOG,
  getActiveListAlbums,
  getDisplayRank,
  getFilteredAlbums,
  LIST_YEARS,
} from "./data.js";
import { applyArtToDOM, getAlbumDetails, getCoverUrl, getThumbUrl, queueArtFetch } from "./art.js";
import { attachPreviews, stopPreviews } from "./previews.js";
import { COLLECTIONS, collectionKind } from "./collection.js";

/** Cached DOM element handles used across UI rendering and event binding. */
export const el = {
  listTabs: document.getElementById("listTabs"),
  listSelect: document.getElementById("listSelect"),
  modalRankGrid: document.getElementById("modalRankGrid"),
  weightSliders: document.getElementById("weightSliders"),
  methodologyLists: document.getElementById("methodologyLists"),
  statLabel: document.getElementById("statLabel"),
  statBadge: document.getElementById("statBadge"),
  statTotal: document.getElementById("statTotal"),
  searchInput: document.getElementById("searchInput"),
  clearSearchBtn: document.getElementById("clearSearchBtn"),
  decadeFilter: document.getElementById("decadeFilter"),
  genreFilter: document.getElementById("genreFilter"),
  sortSelect: document.getElementById("sortSelect"),
  resetFiltersBtn: document.getElementById("resetFiltersBtn"),
  emptyResetBtn: document.getElementById("emptyResetBtn"),
  gridViewBtn: document.getElementById("gridViewBtn"),
  listViewBtn: document.getElementById("listViewBtn"),
  gridView: document.getElementById("gridView"),
  listView: document.getElementById("listView"),
  listTableBody: document.getElementById("listTableBody"),
  emptyState: document.getElementById("emptyState"),
  statFiltered: document.getElementById("statFiltered"),
  statTopArtists: document.getElementById("statTopArtists"),
  insightsToggle: document.getElementById("insightsToggle"),
  insightsBody: document.getElementById("insightsBody"),
  insightsChevron: document.getElementById("insightsChevron"),
  decadeBreakdown: document.getElementById("decadeBreakdown"),
  decadeRange: document.getElementById("decadeRange"),
  genreBreakdown: document.getElementById("genreBreakdown"),
  // Detail Modal
  detailModal: document.getElementById("detailModal"),
  closeDetailBtn: document.getElementById("closeDetailBtn"),
  modalBanner: document.getElementById("modalBanner"),
  modalArtImg: document.getElementById("modalArtImg"),
  modalScorePill: document.getElementById("modalScorePill"),
  modalConsensusScore: document.getElementById("modalConsensusScore"),
  myListBtn: document.getElementById("myListBtn"),
  myListIcon: document.getElementById("myListIcon"),
  myListLabel: document.getElementById("myListLabel"),
  modalTrackFade: document.getElementById("modalTrackFade"),
  modalGenrePill: document.getElementById("modalGenrePill"),
  modalSubgenres: document.getElementById("modalSubgenres"),
  modalTitle: document.getElementById("modalTitle"),
  modalArtist: document.getElementById("modalArtist"),
  modalMetaYear: document.getElementById("modalMetaYear"),
  modalMetaDecade: document.getElementById("modalMetaDecade"),
  modalListCount: document.getElementById("modalListCount"),
  modalLabel: document.getElementById("modalLabel"),
  modalNote: document.getElementById("modalNote"),
  modalTrackCount: document.getElementById("modalTrackCount"),
  modalTrackList: document.getElementById("modalTrackList"),
  modalPersonnelSection: document.getElementById("modalPersonnelSection"),
  modalMusiciansList: document.getElementById("modalMusiciansList"),
  modalProductionList: document.getElementById("modalProductionList"),
  // Weights Controls
  weightsPanel: document.getElementById("weightsPanel"),
  weightsToggle: document.getElementById("weightsToggle"),
  weightsBody: document.getElementById("weightsBody"),
  weightsChevron: document.getElementById("weightsChevron"),
  weightPresets: document.querySelectorAll(".weight-preset"),
  toast: document.getElementById("toast"),
  // Methodology & Pagination
  methodologySection: document.getElementById("methodologySection"),
  paginationBar: document.getElementById("paginationBar"),
  paginationSummary: document.getElementById("paginationSummary"),
  pageSizeSelect: document.getElementById("pageSizeSelect"),
  prevPageBtn: document.getElementById("prevPageBtn"),
  nextPageBtn: document.getElementById("nextPageBtn"),
  pageIndicator: document.getElementById("pageIndicator"),
};

let toastTimeout;

/**
 * Escapes HTML special characters before interpolating JSON metadata into DOM strings.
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
 * Renders a personnel credit list (musicians or production) into a target <ul>.
 * @param {HTMLElement | null} listEl
 * @param {Array<{ name?: string, roles?: string }> | null | undefined} items
 * @returns {void}
 */
function renderPersonnelGroup(listEl, items) {
  if (!listEl) return;
  if (!Array.isArray(items) || items.length === 0) {
    listEl.innerHTML = `<li class="text-zinc-500">&mdash;</li>`;
    return;
  }
  listEl.innerHTML = items
    .map(
      (person) => `
        <li>
          <div class="font-semibold text-zinc-100">${escapeHtml(person.name)}</div>
          <div class="text-[11px] text-zinc-400">${escapeHtml(person.roles)}</div>
        </li>
      `
    )
    .join("");
}

/**
 * Displays a transient toast notification at the bottom of the viewport.
 * @param {string} message
 * @returns {void}
 */
export function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove("opacity-0", "translate-y-4");
  el.toast.classList.add("opacity-100", "translate-y-0");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    el.toast.classList.add("opacity-0", "translate-y-4");
    el.toast.classList.remove("opacity-100", "translate-y-0");
  }, Math.max(2400, message.length * 60)); // long enough to read
}

/**
 * Populates the genre filter dropdown from the loaded catalog.
 * @returns {void}
 */
export function initGenres() {
  const genres = [...new Set(ALL_CATALOG.map((a) => a.genre))].sort();
  el.genreFilter.innerHTML = `<option value="all">All Genres</option>`;
  genres.forEach((g) => {
    const opt = document.createElement("option");
    opt.value = g;
    opt.textContent = g;
    el.genreFilter.appendChild(opt);
  });
}

/**
 * Syncs weight sliders and multiplier labels with current state.
 * @param {object} state
 * @returns {void}
 */
export function syncWeightUI(state) {
  LIST_KEYS.forEach((key) => {
    const value = Number(state.weights[key] ?? 1);
    const slider = el.weightSliders.querySelector(`input[data-weight-key="${key}"]`);
    const label = el.weightSliders.querySelector(`[data-weight-label="${key}"]`);
    if (slider) slider.value = value;
    if (label) label.textContent = `${value.toFixed(1)}×`;
  });
}

/**
 * Builds the list switcher tabs, modal rank comparison columns, and weight
 * sliders from LIST_KEYS / LIST_META, so adding a list needs no markup changes.
 * Call once before the first render (and again if LIST_KEYS changes).
 * @returns {void}
 */
/** The ✓ Owned / ♡ Wish list mark on an album card, or "" (signed out, or in neither). */
function collectionMark(slug) {
  const kind = collectionKind(slug);
  if (!kind) return "";
  const cls = kind === "owned" ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200" : "border-rose-400/40 bg-rose-500/15 text-rose-200";
  return `<span class="rounded-full border px-2 py-0.5 text-[10px] font-semibold ${cls}"><span aria-hidden="true">${COLLECTIONS[kind].icon}</span> ${COLLECTIONS[kind].title}</span>`;
}

// The list tabs (shown from md up; phones use #listSelect).
const LIST_TAB_CLASS = "list-tab flex-1 rounded-xl border px-3 py-2 text-xs font-bold leading-snug transition lg:text-sm";

export function buildListControls() {
  const tabBase = LIST_TAB_CLASS;
  LIST_META.consensus.badge = `All ${LIST_KEYS.length} Lists`;
  el.listTabs.innerHTML = [
    `<button data-list="consensus" class="${tabBase} ${LIST_META.consensus.tabIdle}">
      ${escapeHtml(LIST_META.consensus.name)}
      <span class="ml-1.5 rounded-full bg-black/25 px-1.5 py-0.5 text-[10px] font-semibold">All Lists</span>
    </button>`,
    ...LIST_KEYS.map(
      (key) => `<button data-list="${key}" class="${tabBase} ${LIST_META[key].tabIdle}">
      ${escapeHtml(LIST_META[key].name)}
      <span data-list-year="${key}" class="ml-1.5 rounded-full bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-300"></span>
    </button>`
    ),
  ].join("");
  // Phones get the same choice as one dropdown.
  el.listSelect.innerHTML = ["consensus", ...LIST_KEYS]
    .map((key) => `<option value="${key}">${escapeHtml(key === "consensus" ? "Consensus Top 100" : LIST_META[key].name)}</option>`)
    .join("");

  el.modalRankGrid.classList.add(`sm:grid-cols-${LIST_KEYS.length}`);
  el.modalRankGrid.innerHTML = LIST_KEYS.map(
    (key) => `<div class="px-2 py-2 text-center">
      <div class="flex min-h-[2.5em] items-end justify-center text-[10px] font-semibold uppercase leading-tight tracking-wider text-${LIST_META[key].hue}-400">${escapeHtml(LIST_META[key].column)}</div>
      <div data-rank-key="${key}" class="mt-0.5 text-sm font-black text-white">&mdash;</div>
      <div data-pts-key="${key}" class="text-[10px] font-mono text-zinc-500">0 pts</div>
    </div>`
  ).join("");

  el.weightSliders.classList.add(`sm:grid-cols-${LIST_KEYS.length}`);
  el.weightSliders.innerHTML = LIST_KEYS.map(
    (key) => `<label class="flex flex-col gap-1.5">
      <span class="flex h-4 items-baseline justify-between gap-2 whitespace-nowrap text-[11px] font-semibold">
        <span class="text-${LIST_META[key].hue}-400">${escapeHtml(LIST_META[key].short)} <span data-list-year="${key}" class="font-normal text-zinc-500 sm:hidden"></span></span>
        <span data-weight-label="${key}" class="font-mono text-zinc-200">1.0×</span>
      </span>
      <input data-weight-key="${key}" type="range" min="0" max="2" step="0.1" value="1" class="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-${LIST_META[key].hue}-400" aria-label="${escapeHtml(LIST_META[key].name)} weight" />
    </label>`
  ).join("");

  const names = LIST_KEYS.map((key) => LIST_META[key].column);
  const joined = names.length > 1 ? `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}` : names.join("");
  el.methodologyLists.textContent = `${LIST_KEYS.length} source lists (${joined})`;
}

/**
 * Updates active styling between Grid and List view toggle buttons.
 * @param {object} state
 * @returns {void}
 */
export function syncViewButtons(state) {
  if (state.view === "grid") {
    el.gridViewBtn.className =
      "inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white transition";
    el.listViewBtn.className =
      "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-400 transition hover:text-white";
  } else {
    el.listViewBtn.className =
      "inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white transition";
    el.gridViewBtn.className =
      "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-400 transition hover:text-white";
  }
}

/**
 * Renders compact rank pills for whichever source lists include the album.
 * @param {object} album
 * @returns {string}
 */
function renderRankBadges(album) {
  return LIST_KEYS.filter((key) => album.ranks[key] !== null)
    .map(
      (key) =>
        `<span class="rounded-md px-1.5 py-0.5 text-[10px] font-bold ${LIST_META[key].pill}">${LIST_META[key].short} #${album.ranks[key]}</span>`
    )
    .join("");
}

/**
 * Updates summary stats, top multi-album artists, and decade/genre filter pills.
 * When filters are active, the primary stat card reflects the filtered slice
 * count; when unfiltered, it shows multi-list overlap (Consensus) or average
 * release year (single lists).
 * @param {object} state
 * @param {object[]} filteredList
 * @param {boolean} isFiltered
 * @param {{ onDecadeToggle?: (decade: string) => void, onGenreToggle?: (genre: string) => void }} [callbacks]
 * @returns {void}
 */
function updateMetadata(state, filteredList, isFiltered, callbacks = {}) {
  const { onDecadeToggle, onGenreToggle } = callbacks;
  const active = getActiveListAlbums(state.list);
  const meta = LIST_META[state.list] || LIST_META.consensus;
  el.statBadge.textContent = LIST_YEARS[state.list] ? `${meta.badge} ${LIST_YEARS[state.list]}` : meta.badge;
  el.statBadge.className = `rounded-full px-2 py-0.5 text-[10px] font-semibold ${meta.color}`;

  if (isFiltered) {
    el.statLabel.textContent = "Filtered Matches";
    el.statTotal.textContent = filteredList.length;
    el.statFiltered.textContent = `of ${active.length} in list`;
  } else if (state.list === "consensus") {
    const overlapCount = active.filter((a) => a.listCount >= 2).length;
    el.statLabel.textContent = "Multi-List Overlap";
    el.statTotal.textContent = overlapCount;
    el.statFiltered.textContent = `of ${active.length} in 2+ lists`;
  } else {
    const avgYear = active.length
      ? Math.round(active.reduce((sum, a) => sum + (a.year || 0), 0) / active.length)
      : 0;
    el.statLabel.textContent = "Average Year";
    el.statTotal.textContent = avgYear || "—";
    el.statFiltered.textContent = `${active.length} ranked albums`;
  }

  const artistCounts = {};
  filteredList.forEach((a) => {
    artistCounts[a.artist] = (artistCounts[a.artist] || 0) + 1;
  });

  const multiArtists = Object.entries(artistCounts)
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  el.statTopArtists.innerHTML = multiArtists.length
    ? multiArtists
        .map(
          ([name, count]) =>
            `<span class="flex min-w-0 items-baseline justify-between gap-2 text-zinc-200"><span class="truncate">${escapeHtml(name)}</span><span class="shrink-0 text-[#fa2d48] font-bold">(${count})</span></span>`
        )
        .join("")
    : `<span class="col-span-2 text-zinc-500">No repeat artists in view</span>`;

  const decadeCounts = {};
  DECADES.forEach((d) => {
    decadeCounts[d] = 0;
  });
  active.forEach((a) => {
    const d = getDecade(a.year);
    if (decadeCounts[d] !== undefined) decadeCounts[d]++;
  });

  const years = active.map((a) => Number(a.year)).filter(Number.isFinite);
  el.decadeRange.textContent = years.length
    ? `${Math.min(...years)} – ${Math.max(...years)}`
    : "";

  el.decadeBreakdown.innerHTML = DECADES.map(
    (d) => `
      <button data-decade="${d}" class="decade-pill inline-flex items-center justify-between gap-1.5 rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1 text-xs transition hover:border-[#fa2d48]/60 hover:text-white">
        <span class="font-semibold text-zinc-300">${d}</span>
        <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold text-[#fc5a6e]">${decadeCounts[d]}</span>
      </button>
    `
  ).join("");

  document.querySelectorAll(".decade-pill").forEach((btn) => {
    const dec = btn.getAttribute("data-decade");
    const activeDec = dec === state.decade;
    btn.classList.toggle("border-[#fa2d48]", activeDec);
    btn.classList.toggle("bg-[#fa2d48]/10", activeDec);
    btn.addEventListener("click", () => onDecadeToggle?.(dec));
  });

  const genreCounts = {};
  ALL_CATALOG.forEach((a) => {
    if (a.genre) genreCounts[a.genre] = 0;
  });
  active.forEach((a) => {
    if (genreCounts[a.genre] !== undefined) genreCounts[a.genre]++;
  });
  const genres = Object.keys(genreCounts).sort(
    (a, b) => genreCounts[b] - genreCounts[a] || a.localeCompare(b)
  );

  el.genreBreakdown.innerHTML = genres
    .map(
      (g) => `
      <button data-genre="${escapeHtml(g)}" class="genre-pill inline-flex items-center justify-between gap-1.5 rounded-lg px-2.5 py-1 text-xs transition hover:brightness-125 ${getGenreStyle(g).pill}">
        <span class="truncate font-semibold">${escapeHtml(g)}</span>
        <span class="rounded bg-black/30 px-1.5 py-0.5 text-[10px] font-bold">${genreCounts[g]}</span>
      </button>
    `
    )
    .join("");

  document.querySelectorAll(".genre-pill").forEach((btn) => {
    const genre = btn.getAttribute("data-genre");
    const activeGenre = genre === state.genre;
    btn.classList.toggle("ring-2", activeGenre);
    btn.classList.toggle("ring-white/70", activeGenre);
    btn.addEventListener("click", () => onGenreToggle?.(genre));
  });
}

/**
 * Fills every `[data-list-year]` label with that list's year from lists.json,
 * hiding labels for lists without a year.
 * @returns {void}
 */
export function applyListYears() {
  document.querySelectorAll("[data-list-year]").forEach((node) => {
    const year = LIST_YEARS[node.getAttribute("data-list-year")];
    node.textContent = year ? (node.hasAttribute("data-year-parens") ? `(${year})` : year) : "";
    node.classList.toggle("hidden", !year);
  });
}

/**
 * Shows or hides the stats & methodology panel above the grid.
 * @param {boolean} collapsed
 * @returns {void}
 */
export function setInsightsCollapsed(collapsed) {
  el.insightsBody.classList.toggle("hidden", collapsed);
  el.insightsToggle.setAttribute("aria-expanded", String(!collapsed));
  el.insightsChevron.classList.toggle("-rotate-90", collapsed);
}

/**
 * Renders tabs, metadata, methodology visibility, pagination controls,
 * and the active grid or list view for the current page slice.
 * @param {object} state
 * @param {{ onDecadeToggle?: (decade: string) => void, onGenreToggle?: (genre: string) => void }} [callbacks]
 * @returns {void}
 */
export function renderAll(state, callbacks = {}) {
  const isConsensus = state.list === "consensus";
  el.weightsPanel.classList.toggle("hidden", !isConsensus);
  el.methodologySection?.classList.toggle("hidden", !isConsensus);
  syncViewButtons(state);

  const list = getFilteredAlbums(state);
  const isFiltered = Boolean(
    state.search || state.decade !== "all" || state.genre !== "all" || state.sort !== "rank-asc"
  );

  updateMetadata(state, list, isFiltered, callbacks);

  el.listTabs.querySelectorAll(".list-tab").forEach((tab) => {
    const key = tab.getAttribute("data-list");
    const meta = LIST_META[key] || LIST_META.consensus;
    tab.className = `${LIST_TAB_CLASS} ${key === state.list ? meta.tabActive : meta.tabIdle}`;
    tab.setAttribute("aria-pressed", String(key === state.list));
  });
  if (el.listSelect.value !== state.list) el.listSelect.value = state.list;

  el.resetFiltersBtn.classList.toggle("hidden", !isFiltered);
  el.clearSearchBtn.classList.toggle("hidden", !state.search);

  if (list.length === 0) {
    el.gridView.classList.add("hidden");
    el.listView.classList.add("hidden");
    el.paginationBar?.classList.add("hidden");
    el.emptyState.classList.remove("hidden");
    return;
  }

  el.emptyState.classList.add("hidden");
  el.paginationBar?.classList.remove("hidden");

  const perPage = state.pageSize === "all" ? list.length : Number(state.pageSize) || 20;
  const totalPages = Math.max(1, Math.ceil(list.length / perPage));
  const currentPage = Math.min(Math.max(1, state.page), totalPages);
  state.page = currentPage;

  const startIdx = (currentPage - 1) * perPage;
  const pageItems = list.slice(startIdx, startIdx + perPage);

  if (el.paginationSummary) {
    el.paginationSummary.textContent = `Showing ${startIdx + 1}–${startIdx + pageItems.length} of ${list.length}`;
  }
  if (el.pageIndicator) {
    el.pageIndicator.textContent = `Page ${currentPage} of ${totalPages}`;
  }
  if (el.prevPageBtn) el.prevPageBtn.disabled = currentPage <= 1;
  if (el.nextPageBtn) el.nextPageBtn.disabled = currentPage >= totalPages;

  // Each album's true position in the Consensus Top 100, so the number on a tile stays
  // correct whatever the sort order, filters or search (not its position on the page).
  const consensusRank = new Map(isConsensus ? getActiveListAlbums("consensus").map((a, i) => [a.key, i + 1]) : []);

  if (state.view === "grid") {
    el.gridView.classList.remove("hidden");
    el.listView.classList.add("hidden");
    el.gridView.innerHTML = pageItems
      .map((a, idx) => {
        const absIdx = startIdx + idx;
        const style = getGenreStyle(a.genre);
        const badgeVal = getDisplayRank(a, state.list);
        const displayPos = isConsensus ? `#${consensusRank.get(a.key) ?? absIdx + 1}` : `#${badgeVal}`;
        const cachedUrl = getThumbUrl(a);
        const initials = getInitials(a.title, a.artist);
        return `
          <article data-album-key="${a.key}" class="album-card group relative flex cursor-pointer flex-col rounded-2xl border border-zinc-800/80 bg-[#121216] p-3 transition duration-200 hover:border-zinc-600/80 hover:bg-[#17171c]">
            <div class="mb-2.5 flex items-center justify-between gap-2">
              <div class="relative flex h-20 w-20 shrink-0 items-center">
                <div class="vinyl-disc absolute left-3 h-16 w-16 rounded-full">
                  <div class="absolute inset-0 m-auto h-5 w-5 rounded-full bg-gradient-to-br ${style.gradient} opacity-90"></div>
                  <div class="absolute inset-0 m-auto h-1.5 w-1.5 rounded-full bg-[#09090b]"></div>
                </div>
                <div class="cover-art sleeve-placeholder relative z-10 flex h-20 w-20 flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br ${style.gradient} p-2 shadow-lg">
                  <img data-art-key="${a.key}"${a.thumb ? " data-thumb" : ""} src="${cachedUrl}" alt="${escapeHtml(a.title)} cover" onerror="this.classList.remove('loaded')" class="album-art-img ${cachedUrl ? "loaded" : ""} absolute inset-0 h-full w-full object-cover" loading="lazy" />
                  <span class="relative z-10 self-start rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-black leading-none text-white backdrop-blur-sm">${displayPos}</span>
                  <span class="relative z-10 self-end text-[11px] font-black tracking-wider text-white/75 drop-shadow">${cachedUrl ? "" : initials}</span>
                </div>
              </div>
              <div class="flex flex-col items-end gap-1 self-start">
                <span class="rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${style.pill}">${escapeHtml(a.genre)}</span>
                ${isConsensus ? `<span class="text-[10px] font-mono font-semibold text-zinc-400">${badgeVal} pts</span>` : ""}
                ${collectionMark(a.key)}
              </div>
            </div>

            <h3 class="line-clamp-2 text-sm font-bold leading-snug text-white group-hover:text-[#fa2d48] transition"><a href="/album/${encodeURIComponent(a.key)}" data-album-link>${escapeHtml(a.title)}</a></h3>
            <p class="mt-0.5 line-clamp-1 text-xs text-zinc-400">${escapeHtml(a.artist)}</p>

            <!-- Phones get one plain summary line; the per-list badges show from sm up (and in the pop-up) -->
            <p class="mt-1.5 text-[11px] text-zinc-400 sm:hidden">On ${a.listCount} of ${LIST_KEYS.length} lists${a.avgRank ? ` · avg #${a.avgRank}` : ""}</p>
            <div class="mt-2 hidden flex-wrap gap-1 sm:flex">
              ${renderRankBadges(a)}
            </div>

            <div class="mt-auto flex items-center justify-between pt-2.5 text-[11px] text-zinc-500">
              <span class="font-semibold text-zinc-300">${a.year}</span>
              <span class="truncate pl-2">${escapeHtml(a.label)}</span>
            </div>
          </article>
        `;
      })
      .join("");
  } else {
    el.gridView.classList.add("hidden");
    el.listView.classList.remove("hidden");
    el.listTableBody.innerHTML = pageItems
      .map((a, idx) => {
        const absIdx = startIdx + idx;
        const style = getGenreStyle(a.genre);
        const badgeVal = getDisplayRank(a, state.list);
        const cachedUrl = getThumbUrl(a);
        const initials = getInitials(a.title, a.artist);
        return `
          <tr data-album-key="${a.key}" class="cursor-pointer transition hover:bg-zinc-800/40">
            <td class="px-4 py-3 font-black text-zinc-300">${isConsensus ? `#${consensusRank.get(a.key) ?? absIdx + 1}` : badgeVal}</td>
            <td class="px-4 py-3 font-semibold text-white">
              <div class="flex items-center gap-3">
                <div class="sleeve-placeholder relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-gradient-to-br ${style.gradient} flex items-center justify-center shadow">
                  <span class="text-[10px] font-black text-white/80">${initials}</span>
                  <img data-art-key="${a.key}"${a.thumb ? " data-thumb" : ""} src="${cachedUrl}" alt="${escapeHtml(a.title)}" onerror="this.classList.remove('loaded')" class="album-art-img ${cachedUrl ? "loaded" : ""} absolute inset-0 h-full w-full object-cover" loading="lazy" />
                </div>
                <div class="min-w-0">
                  <div class="truncate font-semibold text-white"><a href="/album/${encodeURIComponent(a.key)}" data-album-link class="hover:underline">${escapeHtml(a.title)}</a></div>
                  ${isConsensus ? `<div class="text-[10px] font-mono text-zinc-500">${badgeVal} Borda pts</div>` : ""}
                </div>
              </div>
            </td>
            <td class="px-4 py-3 text-zinc-300">${escapeHtml(a.artist)}</td>
            <td class="hidden px-4 py-3 lg:table-cell">
              <div class="flex flex-wrap gap-1">${renderRankBadges(a)}</div>
            </td>
            <td class="hidden px-4 py-3 sm:table-cell">
              <span class="inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${style.pill}">${escapeHtml(a.genre)}</span>
            </td>
            <td class="px-4 py-3 text-right font-mono text-xs text-zinc-300">${a.year}</td>
            <td class="hidden px-4 py-3 text-xs text-zinc-500 md:table-cell">${escapeHtml(a.label)}</td>
          </tr>
        `;
      })
      .join("");
  }

  pageItems.forEach((a) => queueArtFetch(a));
}

const MY_LIST_KEY = "bordawax_my_list";

/** Reads a JSON value from localStorage, falling back when missing or unreadable. */
function readStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

/** Writes a JSON value to localStorage, ignoring quota/privacy errors. */
function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    // Ignore storage errors
  }
}

/**
 * Updates the banner score pill and consensus line for the open album, so they
 * track weight changes live while the modal is open.
 * @param {object} state
 * @returns {void}
 */
export function refreshModalScores(state) {
  const album = state.selectedAlbum;
  if (!album) return;
  const consensusPos = getActiveListAlbums("consensus").indexOf(album) + 1;
  const consensusText = consensusPos
    ? `#${consensusPos} · ${album.consensusScore} pts`
    : `${album.consensusScore} pts · outside Top 100`;
  el.modalConsensusScore.textContent = consensusText;
  el.modalScorePill.textContent =
    state.list === "consensus"
      ? consensusText
      : `#${getDisplayRank(album, state.list)} · ${(LIST_META[state.list] || LIST_META.consensus).badge}`;
}

/**
 * Reflects whether the album is saved in My List on the banner action.
 * @param {object} album
 * @returns {void}
 */
function syncMyListButton(album) {
  const saved = readStore(MY_LIST_KEY, []).includes(album.slug);
  el.myListBtn.setAttribute("aria-pressed", String(saved));
  el.myListIcon.textContent = saved ? "✓" : "+";
  el.myListLabel.textContent = saved ? "In My List" : "Add to My List";
}

/**
 * Adds or removes the open album from My List (stored in this browser).
 * @param {object} state
 * @returns {boolean} whether the album is now in My List
 */
export function toggleMyList(state) {
  const album = state.selectedAlbum;
  if (!album) return false;
  const list = readStore(MY_LIST_KEY, []);
  const idx = list.indexOf(album.slug);
  if (idx === -1) list.push(album.slug);
  else list.splice(idx, 1);
  writeStore(MY_LIST_KEY, list);
  syncMyListButton(album);
  return idx === -1;
}

/** Shows the tracklist bottom fade only while more tracks are hidden below. */
export function updateTrackFade() {
  const list = el.modalTrackList;
  if (!list || !el.modalTrackFade) return;
  const moreBelow = list.scrollHeight - list.scrollTop - list.clientHeight > 4;
  el.modalTrackFade.classList.toggle("hidden", !moreBelow);
}

/**
 * Expands or collapses the Adjust Weights controls in the album modal.
 * @param {boolean} expanded
 * @returns {void}
 */
export function setWeightsExpanded(expanded) {
  el.weightsBody.classList.toggle("hidden", !expanded);
  el.weightsToggle.setAttribute("aria-expanded", String(expanded));
  el.weightsChevron.classList.toggle("-rotate-90", !expanded);
}

// Keyboard / screen-reader handling for the album pop-up: the element to refocus on close,
// and the page regions made inert while it is open.
let modalReturnFocus = null;
let modalInerted = [];

/**
 * Opens the album detail modal, populates rank comparisons and metadata,
 * and asynchronously loads track listings and personnel credits.
 * @param {string} key
 * @param {object} state
 * @returns {void}
 */
export function openDetailModal(key, state) {
  const album = CATALOG.get(key);
  if (!album) return;
  state.selectedAlbum = album;

  const style = getGenreStyle(album.genre);
  el.modalBanner.className = `relative flex items-end gap-4 p-5 pt-10 sm:gap-5 sm:p-6 sm:pt-10 bg-gradient-to-br ${style.gradient}`;

  const cachedUrl = getCoverUrl(album);
  el.modalArtImg.classList.remove("loaded");
  if (cachedUrl) {
    applyArtToDOM(album.key, cachedUrl, el.modalArtImg, state.selectedAlbum?.key);
  } else {
    el.modalArtImg.src = "";
    queueArtFetch(album, true);
  }

  el.modalGenrePill.className =
    "inline-flex rounded-full bg-black/35 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white border border-white/20";
  el.modalGenrePill.textContent = album.genre;
  el.modalSubgenres.textContent = (album.subgenres || []).join(" · ");
  el.modalSubgenres.classList.toggle("hidden", !album.subgenres?.length);
  el.modalTitle.textContent = album.title;
  el.modalArtist.textContent = album.artist;
  el.modalMetaYear.textContent = album.year;
  el.modalMetaDecade.textContent = getDecade(album.year);
  el.modalListCount.textContent = `${album.listCount} of ${LIST_KEYS.length} lists · avg #${album.avgRank ?? "—"}`;
  LIST_KEYS.forEach((key) => {
    const rankEl = el.modalRankGrid.querySelector(`[data-rank-key="${key}"]`);
    const ptsEl = el.modalRankGrid.querySelector(`[data-pts-key="${key}"]`);
    if (rankEl) rankEl.textContent = album.ranks[key] ? `#${album.ranks[key]}` : "—";
    if (ptsEl) ptsEl.textContent = `${album.bordaRaw[key]} pts`;
  });
  el.modalLabel.textContent = album.label;
  el.modalLabel.title = album.label || "";
  el.modalNote.textContent = album.note;
  refreshModalScores(state);
  syncMyListButton(album);
  el.modalTrackFade?.classList.add("hidden");

  // Reset tracklist & personnel sections before async fetch
  if (el.modalTrackCount) el.modalTrackCount.textContent = "Loading...";
  if (el.modalTrackList) {
    el.modalTrackList.innerHTML = `<li class="text-zinc-500">Loading track listing...</li>`;
  }
  el.modalPersonnelSection?.classList.add("hidden");
  if (el.modalMusiciansList) el.modalMusiciansList.innerHTML = "";
  if (el.modalProductionList) el.modalProductionList.innerHTML = "";

  const wasClosed = el.detailModal.classList.contains("hidden");
  el.detailModal.classList.remove("hidden");
  el.detailModal.classList.add("flex");
  document.body.style.overflow = "hidden";
  if (wasClosed) {
    // Move focus into the pop-up and shut the page behind it off from Tab and screen readers.
    modalReturnFocus = document.activeElement;
    modalInerted = [...document.body.children].filter((node) => node !== el.detailModal && node.id !== "toast" && node.tagName !== "SCRIPT" && !node.inert);
    modalInerted.forEach((node) => (node.inert = true));
    document.getElementById("closeDetailBtn")?.focus({ preventScroll: true });
  }

  getAlbumDetails(album).then(({ tracks, personnel }) => {
    if (state.selectedAlbum?.key !== album.key) return;

    if (el.modalTrackCount && el.modalTrackList) {
      if (!tracks.length) {
        el.modalTrackCount.textContent = "Unavailable";
        el.modalTrackList.innerHTML = `<li class="text-zinc-500">No track listing available for this album yet.</li>`;
      } else {
        el.modalTrackCount.textContent = `${tracks.length} tracks`;
        requestAnimationFrame(updateTrackFade);
        el.modalTrackList.innerHTML = tracks
          .map((t, idx) => {
            const num = String(t.number ?? idx + 1).padStart(2, "0");
            const writerPart = t.writer ? ` &middot; ${escapeHtml(t.writer)}` : "";
            const creditTitle = t.credit ? ` title="Publishing: ${escapeHtml(t.credit)}"` : "";
            return `
              <li class="flex items-baseline justify-between gap-3 rounded-lg px-2 py-1 hover:bg-zinc-800/50">
                <span data-preview-slot class="min-w-0 truncate"${creditTitle}>
                  <span class="mr-2 font-mono text-[11px] text-zinc-500">${num}</span>
                  <span class="text-zinc-100">${escapeHtml(t.title)}</span>
                  <span class="text-[11px] text-zinc-400">${writerPart}</span>
                </span>
                <span class="shrink-0 font-mono text-[11px] text-zinc-500">${escapeHtml(t.duration || "")}</span>
              </li>
            `;
          })
          .join("");
        attachPreviews(el.modalTrackList, album.slug || album.key, {
          isCurrent: () => state.selectedAlbum?.key === album.key,
          titles: tracks.map((t) => t.title),
          linksTarget: el.modalTrackList.closest("section"),
        });
      }
    }

    const musicians = personnel?.musicians || [];
    const production = personnel?.production || [];
    if (el.modalPersonnelSection && (musicians.length || production.length)) {
      renderPersonnelGroup(el.modalMusiciansList, musicians);
      renderPersonnelGroup(el.modalProductionList, production);
      el.modalPersonnelSection.classList.remove("hidden");
    }
  });
}

/**
 * Closes the album detail modal and clears the selected album guard.
 * @param {object} [state]
 * @returns {void}
 */
export function closeDetailModal(state) {
  // A pop-up opened from a #/album/<slug> link shouldn't reopen on reload.
  if (location.hash.startsWith("#/album/")) history.replaceState(null, "", `${location.pathname}${location.search}`);
  if (state) state.selectedAlbum = null;
  stopPreviews();
  el.detailModal.querySelector("[data-listen-links]")?.remove();
  el.detailModal.classList.add("hidden");
  el.detailModal.classList.remove("flex");
  document.body.style.overflow = "";
  modalInerted.forEach((node) => (node.inert = false));
  modalInerted = [];
  if (modalReturnFocus?.isConnected) modalReturnFocus.focus({ preventScroll: true });
  modalReturnFocus = null;
}

/**
 * Closes any open modal.
 * @param {object} [state]
 * @returns {void}
 */
export function closeAllModals(state) {
  closeDetailModal(state);
}