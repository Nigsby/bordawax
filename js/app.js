/**
 * @fileoverview Application entry point, shared UI/filter state, and event wiring
 * for the Top 100 Albums of All Time archive.
 */

import { WEIGHT_PRESETS, defaultWeights, enableList } from "./config.js";
import {
  closeListPicker,
  fetchCommunity,
  initAccount,
  isSignedIn,
  onSessionChange,
  openListPicker,
  openSignInModal,
  refreshListBadge,
  syncModalListButton,
} from "./account.js";
import { initComments, loadModalComments } from "./comments.js";
import { LIST_KEY, readJson, showGuestNudge } from "./guest.js";
import { clearCollection, loadCollection, mountCollectionButtons, onCollectionChange } from "./collection.js";
import { getActiveListAlbums, loadCatalog, recomputeConsensus } from "./data.js";
import { applyArtToDOM, getCoverUrl, setArtResolvedCallback } from "./art.js";
import {
  closeAllModals,
  closeDetailModal,
  applyListYears,
  buildListControls,
  el,
  initGenres,
  openDetailModal,
  refreshModalScores,
  renderAll,
  setWeightsExpanded,
  toggleMyList,
  updateTrackFade,
  setInsightsCollapsed,
  showToast,
  syncWeightUI,
} from "./ui.js";

/**
 * Shared client-side state for the active list, filters, pagination,
 * consensus weighting, and modal selection.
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
 *   weights: Record<string, number>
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
  weights: defaultWeights(),
};

const INSIGHTS_COLLAPSED_KEY = "bordawax_insights_collapsed";
// Scroll behaviour that honours the system "reduce motion" setting.
const scrollMotion = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/**
 * Recomputes Borda consensus scores using current weights and renders the view.
 * @returns {void}
 */
function rerender() {
  recomputeConsensus(state.weights);
  refreshModalScores(state);
  renderAll(state, {
    onDecadeToggle: (dec) => {
      state.decade = state.decade === dec ? "all" : dec;
      state.page = 1;
      el.decadeFilter.value = state.decade;
      rerender();
    },
    onGenreToggle: (genre) => {
      state.genre = state.genre === genre ? "all" : genre;
      state.page = 1;
      el.genreFilter.value = state.genre;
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
  const chooseList = (key) => {
    state.list = key;
    state.decade = "all";
    state.page = 1;
    el.decadeFilter.value = "all";
    rerender();
  };
  el.listTabs.addEventListener("click", (e) => {
    const tab = e.target.closest(".list-tab");
    if (tab) chooseList(tab.getAttribute("data-list"));
  });
  el.listSelect.addEventListener("change", () => chooseList(el.listSelect.value));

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
      window.scrollTo({ top: 0, behavior: scrollMotion() });
    }
  });

  el.nextPageBtn?.addEventListener("click", () => {
    state.page += 1;
    rerender();
    window.scrollTo({ top: 0, behavior: scrollMotion() });
  });

  // Delegated card/row clicks for the detail modal
  const handleCardClick = (e) => {
    const target = e.target.closest("[data-album-key]");
    if (!target) return;
    // Titles are real /album/<slug> links (for crawlers and new tabs); a plain click still opens the pop-up.
    const link = e.target.closest("a[data-album-link]");
    if (link && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) return;
    if (link) e.preventDefault();
    openAlbum(target.getAttribute("data-album-key"));
  };
  el.gridView.addEventListener("click", handleCardClick);
  el.listTableBody.addEventListener("click", handleCardClick);

  el.closeDetailBtn.addEventListener("click", () => {
    closeListPicker();
    closeDetailModal(state);
  });
  el.detailModal.addEventListener("click", (e) => {
    if (e.target === el.detailModal) {
      closeListPicker();
      closeDetailModal(state);
    }
  });

  // Album modal: My List, weights toggle, tracklist fade
  el.myListBtn.addEventListener("click", (e) => {
    if (isSignedIn()) {
      e.stopPropagation();
      if (document.getElementById("listPicker")) return closeListPicker();
      if (state.selectedAlbum) openListPicker(state.selectedAlbum, el.myListBtn);
      return;
    }
    const added = toggleMyList(state);
    refreshListBadge();
    if (!state.selectedAlbum) return;
    if (added) {
      const n = readGuestList().length;
      showGuestNudge(el.myListBtn, {
        text: `${n === 1 ? "1 album" : `${n} albums`} in My List, saved in this browser.`,
        onSignUp: (button) => openSignInModal({ trigger: button }),
      });
    } else {
      showToast(`Removed ${state.selectedAlbum.title} from My List`);
    }
  });
  let weightsExpanded = false;
  setWeightsExpanded(weightsExpanded);
  el.weightsToggle.addEventListener("click", () => {
    weightsExpanded = !weightsExpanded;
    setWeightsExpanded(weightsExpanded);
  });
  el.modalTrackList.addEventListener("scroll", updateTrackFade, { passive: true });

  // Borda consensus weight presets & sliders
  el.weightPresets.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      if (!WEIGHT_PRESETS[key]) return;
      state.weights = defaultWeights(WEIGHT_PRESETS[key]);
      state.page = 1;
      el.weightPresets.forEach((b) => {
        const active = b === btn;
        b.className = active
          ? "weight-preset whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold transition border-[#fa2d48]/50 bg-[#fa2d48]/20 text-white"
          : "weight-preset whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold transition border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white";
      });
      syncWeightUI(state);
      rerender();
    });
  });

  el.weightSliders.addEventListener("input", (e) => {
    const key = e.target.getAttribute("data-weight-key");
    if (!key) return;
    const next = parseFloat(e.target.value);
    if (!Number.isFinite(next)) return;
    state.weights[key] = next;
    state.page = 1;
    syncWeightUI(state);
    rerender();
  });

  // Collapsible stats & methodology panel (state persisted across visits). Folded by default so a
  // first-time visitor sees the albums straight away; it stays open for anyone who has opened it.
  let insightsCollapsed = true;
  try {
    insightsCollapsed = localStorage.getItem(INSIGHTS_COLLAPSED_KEY) !== "0";
  } catch (_) {}
  setInsightsCollapsed(insightsCollapsed);
  const saveInsightsCollapsed = () => {
    try {
      localStorage.setItem(INSIGHTS_COLLAPSED_KEY, insightsCollapsed ? "1" : "0");
    } catch (_) {}
  };
  el.insightsToggle.addEventListener("click", () => {
    insightsCollapsed = !insightsCollapsed;
    setInsightsCollapsed(insightsCollapsed);
    saveInsightsCollapsed();
  });

  // Header quick actions. Both jump back to the archive first if an account page is showing.
  const onArchive = (then) => {
    if (document.getElementById("archiveView").classList.contains("hidden")) {
      location.hash = "#/";
      requestAnimationFrame(() => requestAnimationFrame(then));
    } else {
      then();
    }
  };
  const jumpToSearch = () =>
    onArchive(() => {
      document.getElementById("searchBox").scrollIntoView({ behavior: scrollMotion(), block: "start" });
      el.searchInput.focus({ preventScroll: true });
      el.searchInput.select();
    });
  document.getElementById("searchJumpBtn").addEventListener("click", jumpToSearch);
  const showMethodology = () =>
    onArchive(() => {
      if (insightsCollapsed) {
        insightsCollapsed = false;
        setInsightsCollapsed(false);
        saveInsightsCollapsed();
      }
      document.getElementById("methodologySection").scrollIntoView({ behavior: scrollMotion(), block: "start" });
    });
  document.getElementById("infoBtn").addEventListener("click", showMethodology);
  // Search and "how it works" in other pages' headers open the homepage as /?find=1 and /?how=1.
  const params = new URLSearchParams(location.search);
  if (params.has("find") || params.has("how")) {
    const action = params.has("find") ? jumpToSearch : showMethodology;
    params.delete("find");
    params.delete("how");
    history.replaceState(null, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    setTimeout(action, 0);
  }
  document.getElementById("introHowBtn").addEventListener("click", showMethodology);
  // Skip link and the header's Top 100 link: scroll to the albums and move keyboard focus there too.
  document.querySelectorAll('[data-jump="albums"]').forEach((link) =>
    link.addEventListener("click", (e) => {
      e.preventDefault();
      onArchive(() => {
        const target = document.getElementById("albums");
        target.scrollIntoView({ behavior: scrollMotion(), block: "start" });
        target.focus({ preventScroll: true });
      });
    })
  );
  // "/" or Cmd/Ctrl+K jumps to search from anywhere (but "/" still types normally inside a field).
  document.addEventListener("keydown", (e) => {
    const typing = e.target.closest?.("input, textarea, select, [contenteditable='true']");
    const shortcut = (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k");
    if (!shortcut) return;
    if (document.getElementById("signInModal") || !el.detailModal.classList.contains("hidden")) return;
    e.preventDefault();
    jumpToSearch();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (document.getElementById("listPicker")) return closeListPicker();
      closeAllModals(state);
    }
  });
}

/**
 * Publishes the default Consensus Top 100 as schema.org structured data (an
 * ItemList of MusicAlbum) so search engines can read the ranking, which is
 * otherwise only drawn by JavaScript. Call once, while the default weights apply.
 * @returns {void}
 */
function publishRankingStructuredData() {
  const origin = "https://bordawax.com";
  const albums = getActiveListAlbums("consensus");
  if (!albums.length) return;
  const data = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "The Consensus Top 100 Albums of All Time",
    description: "Albums ranked by combining the Apple Music, Rolling Stone, Consequence, NME, BBC Radio 2 and Pitchfork readers' album lists with a Borda count.",
    itemListOrder: "https://schema.org/ItemListOrderAscending",
    numberOfItems: albums.length,
    itemListElement: albums.map((album, i) => {
      const cover = getCoverUrl(album);
      return {
        "@type": "ListItem",
        position: i + 1,
        item: {
          "@type": "MusicAlbum",
          "@id": `${origin}/album/${encodeURIComponent(album.slug)}`,
          url: `${origin}/album/${encodeURIComponent(album.slug)}`,
          name: album.title,
          byArtist: { "@type": "MusicGroup", name: album.artist },
          ...(album.year ? { datePublished: String(album.year) } : {}),
          ...(album.genre ? { genre: album.genre } : {}),
          ...(cover && cover.startsWith("./") ? { image: origin + cover.slice(1) } : {}),
        },
      };
    }),
  };
  const script = document.createElement("script");
  script.type = "application/ld+json";
  script.id = "rankingStructuredData";
  script.textContent = JSON.stringify(data);
  document.getElementById("rankingStructuredData")?.remove();
  document.head.appendChild(script);
}

/**
 * Opens the album modal and, for signed-in users, shows which lists contain it.
 * @param {string} key album slug
 * @returns {void}
 */
/**
 * The homepage intro's explanation shows on a first visit; after that the intro is one line
 * (the heading and the quiz ticket), so the albums start higher up.
 */
function initIntro() {
  // Phones: a search placeholder that fits beside the Stats and view buttons.
  const phone = window.matchMedia("(max-width: 767px)");
  const full = el.searchInput.placeholder;
  const fit = () => (el.searchInput.placeholder = phone.matches ? "Search albums…" : full);
  fit();
  phone.addEventListener("change", fit);

  const KEY = "bordawax_seen_intro";
  let seen = false;
  try {
    seen = localStorage.getItem(KEY) === "1";
    localStorage.setItem(KEY, "1");
  } catch (_) {}
  document.getElementById("introText")?.classList.toggle("hidden", seen);
}

/** The intro's quiz ticket: today's quiz number, or your score once you've played it. */
async function initQuizTicket() {
  const ticket = document.getElementById("quizTicket");
  if (!ticket) return;
  let quiz;
  try {
    const res = await fetch("/api/quiz", { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (!res.ok) return;
    quiz = await res.json();
  } catch (_) {
    return;
  }
  document.getElementById("quizTicketNumber").textContent = quiz.number;
  // Members' answers come with the quiz; guests' are kept in this browser by js/quiz.js.
  let answers = quiz.mine;
  if (!answers) {
    try {
      answers = JSON.parse(localStorage.getItem("bordawax_quiz_v1") || "{}").days?.[quiz.date]?.answers || [];
    } catch (_) {
      answers = [];
    }
  }
  const count = quiz.count || quiz.questions?.length || 5;
  const label = document.getElementById("quizTicketLabel");
  if (answers.length >= count) {
    const score = answers.reduce((n, a) => n + (a.points || 0), 0);
    label.textContent = `Played today: ${score}/${count * 3}`;
    ticket.classList.add("is-played");
    ticket.setAttribute("aria-label", `Today's quiz, number ${quiz.number}: played, ${score} out of ${count * 3}. See your result`);
  } else {
    label.textContent = answers.length ? "Finish today's quiz" : "Play today's quiz";
    ticket.setAttribute("aria-label", `${label.textContent}, number ${quiz.number}`);
  }
}

let unmountCollection = null;

function openAlbum(key) {
  closeListPicker();
  openDetailModal(key, state);
  document.getElementById("modalAlbumPageLink").href = `/album/${encodeURIComponent(key)}`;
  if (state.selectedAlbum) {
    syncModalListButton(state.selectedAlbum);
    loadModalComments(state.selectedAlbum);
    unmountCollection?.();
    unmountCollection = mountCollectionButtons(document.getElementById("modalCollection"), state.selectedAlbum, {
      onSignUp: (button) => openSignInModal({ trigger: button }),
      onDone: showToast,
      onError: showToast,
    });
  }
}

const readGuestList = () => {
  const list = readJson(LIST_KEY, []);
  return Array.isArray(list) ? list : [];
};

/**
 * Initializes callbacks, DOM bindings, initial UI sync, and catalog loading.
 * @returns {Promise<void>}
 */
async function init() {
  setArtResolvedCallback((key, url) => {
    applyArtToDOM(key, url, el.modalArtImg, state.selectedAlbum?.key);
  });

  // The Community list joins the consensus only once it's published (>= 5 counted lists).
  const community = await fetchCommunity();
  if (community) {
    enableList("community");
    state.weights = defaultWeights(state.weights);
  }

  buildListControls();
  bindEvents();
  syncWeightUI(state);

  try {
    await loadCatalog(community ? { community: community.ranks } : {});
    applyListYears();
    initGenres();
    rerender();
    publishRankingStructuredData();
  } catch (err) {
    console.error(err);
    showToast("Failed to load archive data JSON files.");
  }

  initIntro();
  initQuizTicket();
  await initAccount({ onOpenAlbum: openAlbum });
  initComments({ getAlbum: () => state.selectedAlbum });
  // Signing in from the modal re-renders its comments with the composer.
  onSessionChange(() => state.selectedAlbum && loadModalComments(state.selectedAlbum));
  // Owned / wanted marks on the album cards follow the signed-in user's collection.
  // Guests' marks come from this browser (js/collection.js); signing in moves them to the account.
  onSessionChange(() => (isSignedIn() ? loadCollection(true) : clearCollection()));
  onCollectionChange(rerender);
  loadCollection();
}

init();