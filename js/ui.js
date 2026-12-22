/**
 * @fileoverview DOM element references, rendering helpers, modals, and
 * export/notification utilities for the Top 100 Albums archive.
 */

import { DECADES, LIST_META, getDecade, getGenreStyle, getInitials } from "./config.js";
import {
  CATALOG,
  ALL_CATALOG,
  getActiveListAlbums,
  getDisplayRank,
  getFilteredAlbums,
} from "./data.js";
import { applyArtToDOM, getAlbumDetails, getCoverUrl, queueArtFetch } from "./art.js";

/** Cached DOM element handles used across UI rendering and event binding. */
export const el = {
  listTabs: document.querySelectorAll(".list-tab"),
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
  decadeBreakdown: document.getElementById("decadeBreakdown"),
  // Detail Modal
  detailModal: document.getElementById("detailModal"),
  closeDetailBtn: document.getElementById("closeDetailBtn"),
  modalBanner: document.getElementById("modalBanner"),
  modalVinyl: document.getElementById("modalVinyl"),
  modalArtImg: document.getElementById("modalArtImg"),
  modalRankBadge: document.getElementById("modalRankBadge"),
  modalGenrePill: document.getElementById("modalGenrePill"),
  modalTitle: document.getElementById("modalTitle"),
  modalArtist: document.getElementById("modalArtist"),
  modalMetaRank: document.getElementById("modalMetaRank"),
  modalMetaYear: document.getElementById("modalMetaYear"),
  modalMetaDecade: document.getElementById("modalMetaDecade"),
  modalListCount: document.getElementById("modalListCount"),
  modalRankAM: document.getElementById("modalRankAM"),
  modalRankRS: document.getElementById("modalRankRS"),
  modalRankCoS: document.getElementById("modalRankCoS"),
  modalRankNME: document.getElementById("modalRankNME"),
  modalPtsAM: document.getElementById("modalPtsAM"),
  modalPtsRS: document.getElementById("modalPtsRS"),
  modalPtsCoS: document.getElementById("modalPtsCoS"),
  modalPtsNME: document.getElementById("modalPtsNME"),
  modalLabel: document.getElementById("modalLabel"),
  modalNote: document.getElementById("modalNote"),
  modalTrackCount: document.getElementById("modalTrackCount"),
  modalTrackList: document.getElementById("modalTrackList"),
  modalPersonnelSection: document.getElementById("modalPersonnelSection"),
  modalMusiciansList: document.getElementById("modalMusiciansList"),
  modalProductionList: document.getElementById("modalProductionList"),
  refetchCoverBtn: document.getElementById("refetchCoverBtn"),
  copyAlbumJsonBtn: document.getElementById("copyAlbumJsonBtn"),
  refreshArtBtn: document.getElementById("refreshArtBtn"),
  // Weights Controls
  weightsPanel: document.getElementById("weightsPanel"),
  weightPresets: document.querySelectorAll(".weight-preset"),
  wAMSlider: document.getElementById("wAMSlider"),
  wRSSlider: document.getElementById("wRSSlider"),
  wCoSSlider: document.getElementById("wCoSSlider"),
  wNMESlider: document.getElementById("wNMESlider"),
  wAMLabel: document.getElementById("wAMLabel"),
  wRSLabel: document.getElementById("wRSLabel"),
  wCoSLabel: document.getElementById("wCoSLabel"),
  wNMELabel: document.getElementById("wNMELabel"),
  // Export Modal
  openExportBtn: document.getElementById("openExportBtn"),
  exportModal: document.getElementById("exportModal"),
  closeExportBtn: document.getElementById("closeExportBtn"),
  exportScopeCurrent: document.getElementById("exportScopeCurrent"),
  exportScopeUnified: document.getElementById("exportScopeUnified"),
  downloadJsonBtn: document.getElementById("downloadJsonBtn"),
  copyJsonBtn: document.getElementById("copyJsonBtn"),
  downloadCsvBtn: document.getElementById("downloadCsvBtn"),
  copyCsvBtn: document.getElementById("copyCsvBtn"),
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
function escapeHtml(value) {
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
        <li class="rounded-lg bg-zinc-900/70 px-2.5 py-1.5">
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
  }, 2400);
}

/**
 * Copies plain text to the clipboard using a temporary textarea fallback.
 * @param {string} text
 * @param {string} [successMsg]
 * @returns {void}
 */
export function copyText(text, successMsg) {
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
    showToast(successMsg || "Copied to clipboard!");
  } catch (_) {
    showToast("Unable to copy automatically.");
  }
}

/**
 * Triggers a browser download for generated export content.
 * @param {string} content
 * @param {string} filename
 * @param {string} mimeType
 * @returns {void}
 */
export function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Downloaded ${filename}`);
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
  el.wAMSlider.value = state.weights.am;
  el.wRSSlider.value = state.weights.rs;
  el.wCoSSlider.value = state.weights.cos;
  el.wNMESlider.value = state.weights.nme;
  el.wAMLabel.textContent = `${Number(state.weights.am).toFixed(1)}×`;
  el.wRSLabel.textContent = `${Number(state.weights.rs).toFixed(1)}×`;
  el.wCoSLabel.textContent = `${Number(state.weights.cos).toFixed(1)}×`;
  el.wNMELabel.textContent = `${Number(state.weights.nme).toFixed(1)}×`;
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
 * Updates active styling for the export modal scope toggle.
 * @param {object} state
 * @returns {void}
 */
export function syncExportScopeUI(state) {
  if (state.exportScope === "unified") {
    el.exportScopeUnified.className =
      "flex-1 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white transition";
    el.exportScopeCurrent.className =
      "flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-400 transition hover:text-white";
  } else {
    el.exportScopeCurrent.className =
      "flex-1 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white transition";
    el.exportScopeUnified.className =
      "flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-400 transition hover:text-white";
  }
}

/**
 * Renders compact rank pills for whichever source lists include the album.
 * @param {object} album
 * @returns {string}
 */
function renderRankBadges(album) {
  const badges = [];
  if (album.ranks.apple !== null) {
    badges.push(
      `<span class="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-300 border border-rose-500/25">AM #${album.ranks.apple}</span>`
    );
  }
  if (album.ranks.rs !== null) {
    badges.push(
      `<span class="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 border border-amber-500/25">RS #${album.ranks.rs}</span>`
    );
  }
  if (album.ranks.cos !== null) {
    badges.push(
      `<span class="rounded-md bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300 border border-cyan-500/25">CoS #${album.ranks.cos}</span>`
    );
  }
  if (album.ranks.nme !== null) {
    badges.push(
      `<span class="rounded-md bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-300 border border-violet-500/25">NME #${album.ranks.nme}</span>`
    );
  }
  return badges.join("");
}

/**
 * Updates summary stats, top multi-album artists, and decade filter pills.
 * When filters are active, the primary stat card reflects the filtered slice
 * count; when unfiltered, it shows multi-list overlap (Consensus) or average
 * release year (single lists).
 * @param {object} state
 * @param {object[]} filteredList
 * @param {boolean} isFiltered
 * @param {(decade: string) => void} [onDecadeToggle]
 * @returns {void}
 */
function updateMetadata(state, filteredList, isFiltered, onDecadeToggle) {
  const active = getActiveListAlbums(state.list);
  const meta = LIST_META[state.list] || LIST_META.consensus;
  el.statBadge.textContent = meta.badge;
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
            `<span class="inline-block mr-2 text-zinc-200">${escapeHtml(name)} <span class="text-[#fa2d48] font-bold">(${count})</span></span>`
        )
        .join("")
    : `<span class="text-zinc-500">No repeat artists in view</span>`;

  const decadeCounts = {};
  DECADES.forEach((d) => {
    decadeCounts[d] = 0;
  });
  active.forEach((a) => {
    const d = getDecade(a.year);
    if (decadeCounts[d] !== undefined) decadeCounts[d]++;
  });

  el.decadeBreakdown.innerHTML = DECADES.map(
    (d) => `
      <button data-decade="${d}" class="decade-pill inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1 text-xs transition hover:border-[#fa2d48]/60 hover:text-white">
        <span class="font-semibold text-zinc-300">${d}</span>
        <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold text-[#fa2d48]">${decadeCounts[d]}</span>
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
}

/**
 * Renders tabs, metadata, methodology visibility, pagination controls,
 * and the active grid or list view for the current page slice.
 * @param {object} state
 * @param {{ onDecadeToggle?: (decade: string) => void }} [callbacks]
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

  updateMetadata(state, list, isFiltered, callbacks.onDecadeToggle);

  el.listTabs.forEach((tab) => {
    const isActive = tab.getAttribute("data-list") === state.list;
    tab.className = isActive
      ? "list-tab flex-1 min-w-[140px] rounded-xl bg-[#fa2d48] px-3.5 py-2.5 text-xs font-bold text-white shadow-lg shadow-rose-950/40 transition sm:text-sm"
      : "list-tab flex-1 min-w-[140px] rounded-xl bg-transparent px-3.5 py-2.5 text-xs font-bold text-zinc-400 transition hover:bg-zinc-800/70 hover:text-white sm:text-sm";
  });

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

  if (state.view === "grid") {
    el.gridView.classList.remove("hidden");
    el.listView.classList.add("hidden");
    el.gridView.innerHTML = pageItems
      .map((a, idx) => {
        const absIdx = startIdx + idx;
        const style = getGenreStyle(a.genre);
        const badgeVal = getDisplayRank(a, state.list);
        const displayPos = isConsensus ? `#${absIdx + 1}` : `#${badgeVal}`;
        const cachedUrl = getCoverUrl(a);
        const initials = getInitials(a.title, a.artist);
        return `
          <article data-album-key="${a.key}" class="album-card group relative flex cursor-pointer flex-col rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 transition duration-200 hover:border-zinc-600/80 hover:bg-[#17171c]">
            <div class="mb-4 flex items-center justify-between gap-2">
              <div class="relative flex h-20 w-20 shrink-0 items-center">
                <div class="vinyl-disc absolute left-3 h-16 w-16 rounded-full">
                  <div class="absolute inset-0 m-auto h-5 w-5 rounded-full bg-gradient-to-br ${style.gradient} opacity-90"></div>
                  <div class="absolute inset-0 m-auto h-1.5 w-1.5 rounded-full bg-[#09090b]"></div>
                </div>
                <div class="cover-art sleeve-placeholder relative z-10 flex h-20 w-20 flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br ${style.gradient} p-2 shadow-lg">
                  <img data-art-key="${a.key}" src="${cachedUrl}" alt="${escapeHtml(a.title)} cover" onerror="this.classList.remove('loaded')" class="album-art-img ${cachedUrl ? "loaded" : ""} absolute inset-0 h-full w-full object-cover" loading="lazy" />
                  <span class="relative z-10 self-start rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-black leading-none text-white backdrop-blur-sm">${displayPos}</span>
                  <span class="relative z-10 self-end text-[11px] font-black tracking-wider text-white/75 drop-shadow">${cachedUrl ? "" : initials}</span>
                </div>
              </div>
              <div class="flex flex-col items-end gap-1 self-start">
                <span class="rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${style.pill}">${escapeHtml(a.genre)}</span>
                ${isConsensus ? `<span class="text-[10px] font-mono font-semibold text-zinc-400">${badgeVal} pts</span>` : ""}
              </div>
            </div>

            <h3 class="line-clamp-2 text-base font-bold leading-snug text-white group-hover:text-[#fa2d48] transition">${escapeHtml(a.title)}</h3>
            <p class="mt-1 line-clamp-1 text-sm text-zinc-400">${escapeHtml(a.artist)}</p>

            <div class="mt-3 flex flex-wrap gap-1.5">
              ${renderRankBadges(a)}
            </div>

            <div class="mt-auto flex items-center justify-between pt-3.5 text-xs text-zinc-500">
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
        const cachedUrl = getCoverUrl(a);
        const initials = getInitials(a.title, a.artist);
        return `
          <tr data-album-key="${a.key}" class="cursor-pointer transition hover:bg-zinc-800/40">
            <td class="px-4 py-3 font-black text-zinc-300">${isConsensus ? `#${absIdx + 1}` : badgeVal}</td>
            <td class="px-4 py-3 font-semibold text-white">
              <div class="flex items-center gap-3">
                <div class="sleeve-placeholder relative h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-gradient-to-br ${style.gradient} flex items-center justify-center shadow">
                  <span class="text-[10px] font-black text-white/80">${initials}</span>
                  <img data-art-key="${a.key}" src="${cachedUrl}" alt="${escapeHtml(a.title)}" onerror="this.classList.remove('loaded')" class="album-art-img ${cachedUrl ? "loaded" : ""} absolute inset-0 h-full w-full object-cover" loading="lazy" />
                </div>
                <div class="min-w-0">
                  <div class="truncate font-semibold text-white">${escapeHtml(a.title)}</div>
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
  const displayRank =
    state.list === "consensus" ? `${album.consensusScore}` : `#${getDisplayRank(album, state.list)}`;

  el.modalBanner.className = `relative flex items-end gap-5 p-6 pb-5 pt-10 bg-gradient-to-br ${style.gradient}`;
  el.modalVinyl.className =
    "sleeve-placeholder relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/20 bg-black/30 backdrop-blur-md shadow-2xl sm:h-28 sm:w-28";

  const cachedUrl = getCoverUrl(album);
  el.modalArtImg.classList.remove("loaded");
  if (cachedUrl) {
    applyArtToDOM(album.key, cachedUrl, el.modalArtImg, state.selectedAlbum?.key);
  } else {
    el.modalArtImg.src = "";
    queueArtFetch(album, true);
  }

  el.modalRankBadge.textContent = displayRank;
  el.modalGenrePill.className =
    "mb-2 inline-flex rounded-full bg-black/35 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-white border border-white/20";
  el.modalGenrePill.textContent = album.genre;
  el.modalTitle.textContent = album.title;
  el.modalArtist.textContent = album.artist;
  el.modalMetaRank.textContent = `${album.consensusScore} pts`;
  el.modalMetaYear.textContent = album.year;
  el.modalMetaDecade.textContent = getDecade(album.year);
  el.modalListCount.textContent = `${album.listCount} of 4 lists · avg #${album.avgRank ?? "—"}`;
  el.modalRankAM.textContent = album.ranks.apple ? `#${album.ranks.apple}` : "Not in Top 100";
  el.modalRankRS.textContent = album.ranks.rs ? `#${album.ranks.rs}` : "Not in Top 100";
  el.modalRankCoS.textContent = album.ranks.cos ? `#${album.ranks.cos}` : "Not in Top 100";
  el.modalRankNME.textContent = album.ranks.nme ? `#${album.ranks.nme}` : "Not in Top 100";
  el.modalPtsAM.textContent = `${album.bordaRaw.apple} Borda pts`;
  el.modalPtsRS.textContent = `${album.bordaRaw.rs} Borda pts`;
  el.modalPtsCoS.textContent = `${album.bordaRaw.cos} Borda pts`;
  el.modalPtsNME.textContent = `${album.bordaRaw.nme} Borda pts`;
  el.modalLabel.textContent = album.label;
  el.modalNote.textContent = album.note;

  // Reset tracklist & personnel sections before async fetch
  if (el.modalTrackCount) el.modalTrackCount.textContent = "Loading...";
  if (el.modalTrackList) {
    el.modalTrackList.innerHTML = `<li class="text-zinc-500">Loading track listing...</li>`;
  }
  el.modalPersonnelSection?.classList.add("hidden");
  if (el.modalMusiciansList) el.modalMusiciansList.innerHTML = "";
  if (el.modalProductionList) el.modalProductionList.innerHTML = "";

  el.detailModal.classList.remove("hidden");
  el.detailModal.classList.add("flex");
  document.body.style.overflow = "hidden";

  getAlbumDetails(album).then(({ tracks, personnel }) => {
    if (state.selectedAlbum?.key !== album.key) return;

    if (el.modalTrackCount && el.modalTrackList) {
      if (!tracks.length) {
        el.modalTrackCount.textContent = "Pilot only";
        el.modalTrackList.innerHTML = `<li class="text-zinc-500">Track listings are currently enabled for Abbey Road.</li>`;
      } else {
        el.modalTrackCount.textContent = `${tracks.length} tracks`;
        el.modalTrackList.innerHTML = tracks
          .map((t, idx) => {
            const num = String(t.number ?? idx + 1).padStart(2, "0");
            const writerPart = t.writer ? ` &middot; ${escapeHtml(t.writer)}` : "";
            const creditTitle = t.credit ? ` title="Publishing: ${escapeHtml(t.credit)}"` : "";
            return `
              <li class="flex items-baseline justify-between gap-3 rounded-lg px-2 py-1 hover:bg-zinc-800/50">
                <span class="min-w-0 truncate"${creditTitle}>
                  <span class="mr-2 font-mono text-[11px] text-zinc-500">${num}</span>
                  <span class="text-zinc-100">${escapeHtml(t.title)}</span>
                  <span class="text-[11px] text-zinc-400">${writerPart}</span>
                </span>
                <span class="shrink-0 font-mono text-[11px] text-zinc-500">${escapeHtml(t.duration || "")}</span>
              </li>
            `;
          })
          .join("");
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
  if (state) state.selectedAlbum = null;
  el.detailModal.classList.add("hidden");
  el.detailModal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Opens the database export modal.
 * @returns {void}
 */
export function openExportModal() {
  el.exportModal.classList.remove("hidden");
  el.exportModal.classList.add("flex");
  document.body.style.overflow = "hidden";
}

/**
 * Closes the database export modal.
 * @returns {void}
 */
export function closeExportModal() {
  el.exportModal.classList.add("hidden");
  el.exportModal.classList.remove("flex");
  document.body.style.overflow = "";
}

/**
 * Closes both detail and export modals.
 * @param {object} [state]
 * @returns {void}
 */
export function closeAllModals(state) {
  closeDetailModal(state);
  closeExportModal();
}