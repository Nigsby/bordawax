/**
 * @fileoverview Application entry point, shared UI/filter state, and event wiring
 * for the Top 100 Albums of All Time archive.
 */

import { WEIGHT_PRESETS } from "./config.js";
import {
  formatExportRecords,
  generateCSV,
  loadCatalog,
  recomputeConsensus,
} from "./data.js";
import {
  applyArtToDOM,
  clearArtCache,
  refetchAlbumArt,
  setArtResolvedCallback,
} from "./art.js";
import {
  closeAllModals,
  closeDetailModal,
  closeExportModal,
  copyText,
  downloadFile,
  el,
  initGenres,
  openDetailModal,
  openExportModal,
  renderAll,
  showToast,
  syncExportScopeUI,
  syncWeightUI,
} from "./ui.js";

/**
 * Shared client-side state for the active list, filters, pagination,
 * consensus weighting, exports, and modal selection.
 * @type {{
 *   list: string,
 *   search: string,
 *   decade: string,
 *   genre: string,
 *   sort: string,
 *   view: "grid" | "list",
 *   page: number,
 *   pageSize: number | "all",
 *   selectedAlbum: object | null,
 *   exportScope: "current" | "unified",
 *   weights: { am: number, rs: number, cos: number, nme: number }
 * }}
 */
export const state = {
  list: "consensus",
  search: "",
  decade: "all",
  genre: "all",
  sort: "rank-asc",
  view: "grid",
  page: 1,
  pageSize: 20,
  selectedAlbum: null,
  exportScope: "current",
  weights: { am: 1.0, rs: 1.0, cos: 1.0, nme: 1.0 },
};

/**
 * Recomputes Borda consensus scores using current weights and renders the view.
 * @returns {void}
 */
function rerender() {
  recomputeConsensus(state.weights);
  renderAll(state, {
    onDecadeToggle: (dec) => {
      state.decade = state.decade === dec ? "all" : dec;
      state.page = 1;
      el.decadeFilter.value = state.decade;
      rerender();
    },
  });
}

/**
 * Resets search, decade, genre, sort, and pagination back to defaults.
 * @returns {void}
 */
function resetFilters() {
  state.search = "";
  state.decade = "all";
  state.genre = "all";
  state.sort = "rank-asc";
  state.page = 1;
  el.searchInput.value = "";
  el.decadeFilter.value = "all";
  el.genreFilter.value = "all";
  el.sortSelect.value = "rank-asc";
  rerender();
}

/**
 * Attaches DOM event listeners for navigation, filtering, pagination,
 * consensus weights, artwork caching, exports, and modals.
 * @returns {void}
 */
function bindEvents() {
  // List tab switching resets decade and pagination
  el.listTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      state.list = tab.getAttribute("data-list");
      state.decade = "all";
      state.page = 1;
      el.decadeFilter.value = "all";
      rerender();
    });
  });

  // Search & filter controls
  el.searchInput.addEventListener("input", (e) => {
    state.search = e.target.value;
    state.page = 1;
    rerender();
  });

  el.clearSearchBtn.addEventListener("click", () => {
    state.search = "";
    state.page = 1;
    el.searchInput.value = "";
    el.searchInput.focus();
    rerender();
  });

  el.decadeFilter.addEventListener("change", (e) => {
    state.decade = e.target.value;
    state.page = 1;
    rerender();
  });

  el.genreFilter.addEventListener("change", (e) => {
    state.genre = e.target.value;
    state.page = 1;
    rerender();
  });

  el.sortSelect.addEventListener("change", (e) => {
    state.sort = e.target.value;
    state.page = 1;
    rerender();
  });

  el.resetFiltersBtn.addEventListener("click", resetFilters);
  el.emptyResetBtn.addEventListener("click", resetFilters);

  // View & pagination controls
  el.gridViewBtn.addEventListener("click", () => {
    state.view = "grid";
    rerender();
  });

  el.listViewBtn.addEventListener("click", () => {
    state.view = "list";
    rerender();
  });

  el.pageSizeSelect?.addEventListener("change", (e) => {
    state.pageSize = e.target.value === "all" ? "all" : Number(e.target.value);
    state.page = 1;
    rerender();
  });

  el.prevPageBtn?.addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      rerender();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  el.nextPageBtn?.addEventListener("click", () => {
    state.page += 1;
    rerender();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  // Delegated card/row clicks for the detail modal
  const handleCardClick = (e) => {
    const target = e.target.closest("[data-album-key]");
    if (!target) return;
    openDetailModal(target.getAttribute("data-album-key"), state);
  };
  el.gridView.addEventListener("click", handleCardClick);
  el.listTableBody.addEventListener("click", handleCardClick);

  el.closeDetailBtn.addEventListener("click", () => closeDetailModal(state));
  el.detailModal.addEventListener("click", (e) => {
    if (e.target === el.detailModal) closeDetailModal(state);
  });

  el.copyAlbumJsonBtn.addEventListener("click", () => {
    if (!state.selectedAlbum) return;
    copyText(
      JSON.stringify(state.selectedAlbum, null, 2),
      `Copied JSON for ${state.selectedAlbum.title}`
    );
  });

  // Borda consensus weight presets & sliders
  el.weightPresets.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      if (!WEIGHT_PRESETS[key]) return;
      state.weights = { ...WEIGHT_PRESETS[key] };
      state.page = 1;
      el.weightPresets.forEach((b) => {
        const active = b === btn;
        b.className = active
          ? "weight-preset rounded-lg bg-[#fa2d48]/20 border border-[#fa2d48]/50 px-2.5 py-1 text-[11px] font-semibold text-white transition"
          : "weight-preset rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1 text-[11px] font-semibold text-zinc-400 hover:text-white transition";
      });
      syncWeightUI(state);
      rerender();
    });
  });

  [
    [el.wAMSlider, "am"],
    [el.wRSSlider, "rs"],
    [el.wCoSSlider, "cos"],
    [el.wNMESlider, "nme"],
  ].forEach(([slider, key]) => {
    slider.addEventListener("input", (e) => {
      const next = parseFloat(e.target.value);
      if (!Number.isFinite(next)) return;
      state.weights[key] = next;
      state.page = 1;
      syncWeightUI(state);
      rerender();
    });
  });

  // Cover art cache refresh actions
  el.refreshArtBtn.addEventListener("click", () => {
    clearArtCache();
    showToast("Cleared cached covers — refetching originals...");
    rerender();
  });

  el.refetchCoverBtn.addEventListener("click", () => {
    if (!state.selectedAlbum) return;
    const album = state.selectedAlbum;
    const result = refetchAlbumArt(album);
    if (result.verified) {
      applyArtToDOM(album.key, result.url, el.modalArtImg, state.selectedAlbum?.key);
      showToast(`Verified original cover restored for ${album.title}`);
    } else {
      showToast(`Refetching cover for ${album.title}...`);
    }
  });

  // Export modal & JSON/CSV actions
  el.openExportBtn.addEventListener("click", openExportModal);
  el.closeExportBtn.addEventListener("click", closeExportModal);
  el.exportModal.addEventListener("click", (e) => {
    if (e.target === el.exportModal) closeExportModal();
  });

  el.exportScopeCurrent.addEventListener("click", () => {
    state.exportScope = "current";
    syncExportScopeUI(state);
  });

  el.exportScopeUnified.addEventListener("click", () => {
    state.exportScope = "unified";
    syncExportScopeUI(state);
  });

  const activeScope = () => (state.exportScope === "unified" ? "unified" : state.list);

  el.downloadJsonBtn.addEventListener("click", () => {
    const scope = activeScope();
    const records = formatExportRecords(scope);
    downloadFile(JSON.stringify(records, null, 2), `top-albums-${scope}.json`, "application/json");
  });

  el.copyJsonBtn.addEventListener("click", () => {
    const scope = activeScope();
    const records = formatExportRecords(scope);
    copyText(JSON.stringify(records, null, 2), `Copied ${records.length}-album JSON (${scope})!`);
  });

  el.downloadCsvBtn.addEventListener("click", () => {
    const scope = activeScope();
    downloadFile(generateCSV(scope), `top-albums-${scope}.csv`, "text/csv;charset=utf-8;");
  });

  el.copyCsvBtn.addEventListener("click", () => {
    const scope = activeScope();
    copyText(generateCSV(scope), `Copied CSV database (${scope})!`);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllModals(state);
  });
}

/**
 * Initializes callbacks, DOM bindings, initial UI sync, and catalog loading.
 * @returns {Promise<void>}
 */
async function init() {
  setArtResolvedCallback((key, url) => {
    applyArtToDOM(key, url, el.modalArtImg, state.selectedAlbum?.key);
  });

  bindEvents();
  syncWeightUI(state);
  syncExportScopeUI(state);

  try {
    await loadCatalog();
    initGenres();
    rerender();
  } catch (err) {
    console.error(err);
    showToast("Failed to load archive data JSON files.");
  }
}

init();