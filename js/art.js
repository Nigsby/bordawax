/**
 * @fileoverview Cover art resolution, iTunes lookup queue, localStorage caching,
 * and pilot album detail (tracklist + personnel) loader.
 */

import { ART_CACHE_KEY, OLD_ART_CACHE_KEY, normKey } from "./config.js";

/** Terms that indicate reissues, tributes, or non-standard editions during search scoring. */
const EXCLUDE_ART_TERMS = [
  "tribute",
  "karaoke",
  "deluxe",
  "remaster",
  "remastered",
  "anniversary",
  "live",
  "cover",
  "piano",
  "instrumental",
  "soundtrack",
  "expanded",
  "edition",
  "versions",
  "box set",
];

// Direct verified original studio cover URLs (keyed by normalized title;
// composite title+artist lookups are checked first in getVerifiedCoverUrl).
export const VERIFIED_ORIGINAL_COVERS = {
  [normKey("Abbey Road The Beatles")]: "./assets/covers/abbey-road-the-beatles.jpg",	
  [normKey("Nevermind Nirvana")]: "./assets/covers/nevermind-nirvana.jpg",
  [normKey("The Queen Is Dead The Smiths")]: "./assets/covers/the-queen-is-dead-the-smiths.png",
  [normKey("Pet Sounds The Beach Boys")]: "./assets/covers/pet-sounds-the-beach-boys.jpg",
  [normKey("Revolver The Beatles")]: "./assets/covers/revolver-the-beatles.jpg",
  [normKey("What's Going On Marvin Gaye")]: "./assets/covers/whats-going-on-marvin-gaye.jpg",
  [normKey("Songs in the Key of Life Stevie Wonder")]: "./assets/covers/songs-in-the-key-of-life-stevie-wonder.png",
  [normKey("Hunky Dory David Bowie")]: "./assets/covers/hunky-dory-david-bowie.jpg",	
  
  [normKey("Is This It")]: "https://upload.wikimedia.org/wikipedia/en/0/09/The_Strokes_-_Is_This_It_cover.png",
  [normKey("The Stone Roses")]: "https://upload.wikimedia.org/wikipedia/en/f/ff/The_Stone_Roses_album_cover.jpg",
  [normKey("Different Class")]: "https://upload.wikimedia.org/wikipedia/en/c/c8/Pulp_-_Different_Class.png",
  [normKey("Definitely Maybe")]: "https://upload.wikimedia.org/wikipedia/en/d/d4/OasisDefinitelyMaybealbumcover.jpg",
  [normKey("Thriller")]: "https://upload.wikimedia.org/wikipedia/en/5/55/Michael_Jackson_-_Thriller.png",
  [normKey("Purple Rain")]: "https://upload.wikimedia.org/wikipedia/en/9/9c/Princepurplerain.jpg",
  [normKey("Rumours")]: "https://upload.wikimedia.org/wikipedia/en/f/fb/FMacRumours.PNG",
  [normKey("The Miseducation of Lauryn Hill")]: "https://upload.wikimedia.org/wikipedia/en/5/55/LaurynHillTheMiseducationofLaurynHillalbumcover.jpg",
  [normKey("OK Computer")]: "https://upload.wikimedia.org/wikipedia/en/b/ba/Radioheadokcomputer.png",
  [normKey("Kid A")]: "https://upload.wikimedia.org/wikipedia/en/0/02/Radioheadkida.png",
  [normKey("To Pimp a Butterfly")]: "https://upload.wikimedia.org/wikipedia/en/f/f6/Kendrick_Lamar_-_To_Pimp_a_Butterfly.png",
  [normKey("Blonde")]: "https://upload.wikimedia.org/wikipedia/en/a/a0/Blonde_-_Frank_Ocean.jpeg",
  [normKey("London Calling")]: "https://upload.wikimedia.org/wikipedia/en/0/00/TheClashLondonCallingalbumcover.jpg",
  [normKey("The Dark Side of the Moon")]: "https://upload.wikimedia.org/wikipedia/en/3/3b/Dark_Side_of_the_Moon.png",
  [normKey("Sgt. Pepper's Lonely Hearts Club Band")]: "https://upload.wikimedia.org/wikipedia/en/5/50/Sgt._Pepper%27s_Lonely_Hearts_Club_Band_album_painting.jpg",
  [normKey("The Beatles (White Album)")]: "https://upload.wikimedia.org/wikipedia/en/2/20/TheBeatles68albumcover.jpg",
  [normKey("Rubber Soul")]: "https://upload.wikimedia.org/wikipedia/en/7/74/Rubber_Soul.jpg",
  [normKey("Highway 61 Revisited")]: "https://upload.wikimedia.org/wikipedia/en/9/95/Bob_Dylan_-_Highway_61_Revisited.jpg",
  [normKey("Blonde on Blonde")]: "https://upload.wikimedia.org/wikipedia/en/0/0b/Bob_Dylan_-_Blonde_on_Blonde.jpg",
  [normKey("Blood on the Tracks")]: "https://upload.wikimedia.org/wikipedia/en/6/63/Blood_on_the_Tracks.jpg",
  [normKey("Blue")]: "https://upload.wikimedia.org/wikipedia/en/e/e1/Joni_Mitchell_-_Blue.jpg",
  [normKey("Born to Run")]: "https://upload.wikimedia.org/wikipedia/en/7/7a/Bruce_springsteen_born_to_run.jpg",
  [normKey("The Rise and Fall of Ziggy Stardust and the Spiders from Mars")]: "https://upload.wikimedia.org/wikipedia/en/0/01/ZiggyStardust.jpg",
  [normKey("Kind of Blue")]: "https://upload.wikimedia.org/wikipedia/en/9/9c/Miles_Davis_-_Kind_of_Blue.jpg",
  [normKey("A Love Supreme")]: "https://upload.wikimedia.org/wikipedia/en/9/9a/John_Coltrane_-_A_Love_Supreme.jpg",
  [normKey("My Beautiful Dark Twisted Fantasy")]: "https://upload.wikimedia.org/wikipedia/en/b/be/MBDTF_ALT.jpg",
  [normKey("good kid, m.A.A.d city")]: "https://upload.wikimedia.org/wikipedia/en/9/93/Kendrick_-_good_kid%2C_m.A.A.d_city_%28Deluxe_album_cover%29.jpg",
  [normKey("Illmatic")]: "https://upload.wikimedia.org/wikipedia/en/2/27/IllmaticNas.jpg",
  [normKey("Ready to Die")]: "https://upload.wikimedia.org/wikipedia/en/7/72/Ready_To_Die.jpg",
  [normKey("Enter the Wu-Tang (36 Chambers)")]: "https://upload.wikimedia.org/wikipedia/en/5/53/Wu-Tang_Clan_Enter_the_Wu-Tang_album_cover.jpg",
  [normKey("The Low End Theory")]: "https://upload.wikimedia.org/wikipedia/en/4/42/ATribeCalledQuestTheLowEndTheory.jpg",
  [normKey("It Takes a Nation of Millions to Hold Us Back")]: "https://upload.wikimedia.org/wikipedia/en/4/4e/Public_Enemy_-_It_Takes_a_Nation_of_Millions_to_Hold_Us_Back.jpg",
  [normKey("The Velvet Underground & Nico")]: "https://upload.wikimedia.org/wikipedia/en/0/0f/Velvet_underground_and_nico_banana.jpg",
  [normKey("Are You Experienced")]: "https://upload.wikimedia.org/wikipedia/en/3/3a/Are_You_Experienced_-_US_cover-2.jpg",
  [normKey("Electric Ladyland")]: "https://upload.wikimedia.org/wikipedia/en/f/f3/Electric_Ladyland.jpg",
  [normKey("Exile on Main St.")]: "https://upload.wikimedia.org/wikipedia/en/c/ca/Exile_on_Main_St..jpg",
  [normKey("Let It Bleed")]: "https://upload.wikimedia.org/wikipedia/en/c/c0/Let_It_Bleed.jpg",
  [normKey("Led Zeppelin IV")]: "https://upload.wikimedia.org/wikipedia/en/2/26/Led_Zeppelin_-_Led_Zeppelin_IV.jpg",
  [normKey("Who's Next")]: "https://upload.wikimedia.org/wikipedia/en/4/44/Whos_next.jpg",
  [normKey("Hounds of Love")]: "https://upload.wikimedia.org/wikipedia/en/3/3f/Kate_Bush_-_Hounds_of_Love.jpg",
  [normKey("Tapestry")]: "https://upload.wikimedia.org/wikipedia/en/5/51/Carole_King_-_Tapestry.jpg",
  [normKey("Horses")]: "https://upload.wikimedia.org/wikipedia/en/0/08/Patti_Smith_-_Horses.jpg",
  [normKey("Remain in Light")]: "https://upload.wikimedia.org/wikipedia/en/2/2d/Talking_Heads_-_Remain_in_Light.jpg",
  [normKey("Innervisions")]: "https://upload.wikimedia.org/wikipedia/en/0/06/Innervisions.jpg",
  [normKey("Homogenic")]: "https://upload.wikimedia.org/wikipedia/en/2/2e/Bj%C3%B6rk_-_Homogenic_album_cover.png",
  [normKey("Sign o' the Times")]: "https://upload.wikimedia.org/wikipedia/en/2/26/Sign_%27o%27_the_Times.jpg",
  [normKey("Disintegration")]: "https://upload.wikimedia.org/wikipedia/en/b/b8/Disintegration_album_cover.jpg",
  [normKey("In Rainbows")]: "https://upload.wikimedia.org/wikipedia/en/1/14/In_rainbows.png",
  [normKey("Loveless")]: "https://upload.wikimedia.org/wikipedia/en/4/4b/My_Bloody_Valentine_-_Loveless.png",
  [normKey("Doolittle")]: "https://upload.wikimedia.org/wikipedia/en/4/47/Pixies_-_Doolittle.jpg",
  [normKey("Unknown Pleasures")]: "https://upload.wikimedia.org/wikipedia/en/9/90/Unknown_Pleasures_Joy_Division_LP_cover.jpg",
  [normKey("Closer")]: "https://upload.wikimedia.org/wikipedia/en/7/79/Joy_Division_-_Closer.jpg",
  [normKey("Marquee Moon")]: "https://upload.wikimedia.org/wikipedia/en/6/64/Television_-_Marquee_Moon.jpg",
  [normKey("Discovery")]: "https://upload.wikimedia.org/wikipedia/en/a/ae/Daft_Punk_-_Discovery.jpg",
  [normKey("Dummy")]: "https://upload.wikimedia.org/wikipedia/en/9/9d/Portishead_-_Dummy.png",
  [normKey("Back to Black")]: "https://upload.wikimedia.org/wikipedia/en/6/67/Amy_Winehouse_-_Back_to_Black_%28album%29.png",
  [normKey("Lemonade")]: "https://upload.wikimedia.org/wikipedia/en/5/53/Beyonce_-_Lemonade_%28Official_Album_Cover%29.png",
  [normKey("21")]: "https://upload.wikimedia.org/wikipedia/en/1/1b/Adele_-_21.png",
  [normKey("Aquemini")]: "https://upload.wikimedia.org/wikipedia/en/7/7a/OutKast_-_Aquemini.jpg",
  [normKey("The Blueprint")]: "https://upload.wikimedia.org/wikipedia/en/2/2c/Jay-Z_-_The_Blueprint.jpg",
  [normKey("Voodoo")]: "https://upload.wikimedia.org/wikipedia/en/3/3c/D%27Angelo_-_Voodoo.jpg",
  [normKey("Graceland")]: "https://upload.wikimedia.org/wikipedia/en/7/78/Paul_Simon_-_Graceland.jpg",
  [normKey("Ramones")]: "https://upload.wikimedia.org/wikipedia/en/b/bb/Ramones_album_cover.jpg",
  [normKey("Appetite for Destruction")]: "https://upload.wikimedia.org/wikipedia/en/6/60/Guns_N%27_Roses_-_Appetite_for_Destruction_album_cover.jpg",
  [normKey("Master of Puppets")]: "https://upload.wikimedia.org/wikipedia/en/b/b2/Metallica_-_Master_of_Puppets_cover.jpg",
  [normKey("Paranoid")]: "https://upload.wikimedia.org/wikipedia/en/6/64/Black_Sabbath_-_Paranoid.jpg",
  [normKey("Back in Black")]: "https://upload.wikimedia.org/wikipedia/en/3/3e/ACDC_Back_in_Black_cover.jpg",
  [normKey("Exodus")]: "https://upload.wikimedia.org/wikipedia/en/3/38/Bob_Marley_-_Exodus.jpg",
  [normKey("Aja")]: "https://upload.wikimedia.org/wikipedia/en/4/49/Aja_album_cover.jpg",
  [normKey("Harvest")]: "https://upload.wikimedia.org/wikipedia/en/5/53/Neil_Young_-_Harvest.jpg",
  [normKey("After the Gold Rush")]: "https://upload.wikimedia.org/wikipedia/en/7/76/Neil_Young_-_After_the_Gold_Rush.jpg",
  [normKey("The Joshua Tree")]: "https://upload.wikimedia.org/wikipedia/en/6/6b/The_Joshua_Tree.png",
  [normKey("Like a Prayer")]: "https://upload.wikimedia.org/wikipedia/en/2/2f/Madonna_-_Like_a_Prayer_%28album_cover%29.png",
  [normKey("Jagged Little Pill")]: "https://upload.wikimedia.org/wikipedia/en/6/69/Alanis_Morissette_-_Jagged_Little_Pill.jpg",
  [normKey("Control")]: "https://upload.wikimedia.org/wikipedia/en/2/25/Janet_Jackson_-_Control.png",
  [normKey("Straight Outta Compton")]: "https://upload.wikimedia.org/wikipedia/en/1/17/Straight_Outta_Compton_album_cover.jpg",
  [normKey("I Never Loved a Man the Way I Love You")]: "https://upload.wikimedia.org/wikipedia/en/8/87/INeverLovedAMan.jpg",
  [normKey("Off the Wall")]: "https://upload.wikimedia.org/wikipedia/en/7/7b/Michael_Jackson_-_Off_the_Wall.png",
  [normKey("Station to Station")]: "https://upload.wikimedia.org/wikipedia/en/e/e5/Station_to_Station_%28album_cover%29.jpg",
  [normKey("Low")]: "https://upload.wikimedia.org/wikipedia/en/7/76/David_Bowie_-_Low.jpg",
  [normKey("Screamadelica")]: "https://upload.wikimedia.org/wikipedia/en/5/5b/Primal_Scream_-_Screamadelica.jpg",
  [normKey("Parklife")]: "https://upload.wikimedia.org/wikipedia/en/7/7b/BlurParklife.jpg",
  [normKey("The Bends")]: "https://upload.wikimedia.org/wikipedia/en/8/8d/Radioheadthebends.jpg",
  [normKey("Automatic for the People")]: "https://upload.wikimedia.org/wikipedia/en/4/48/REM_Automatic_for_the_People.jpg",
  [normKey("Mezzanine")]: "https://upload.wikimedia.org/wikipedia/en/a/a1/Massive_Attack_-_Mezzanine.png",
  [normKey("Turn on the Bright Lights")]: "https://upload.wikimedia.org/wikipedia/en/c/c8/Interpol_-_Turn_on_the_Bright_Lights.jpg",
  [normKey("Funeral")]: "https://upload.wikimedia.org/wikipedia/en/2/2d/Arcade_Fire_-_Funeral.jpg",
  [normKey("Channel Orange")]: "https://upload.wikimedia.org/wikipedia/en/2/28/Channel_ORANGE.jpg",
  [normKey("Norman Fucking Rockwell!")]: "https://upload.wikimedia.org/wikipedia/en/1/1d/Lana_Del_Rey_-_Norman_Fucking_Rockwell.png",
  [normKey("When We All Fall Asleep, Where Do We Go?")]: "https://upload.wikimedia.org/wikipedia/en/3/38/Billie_Eilish_-_When_We_All_Fall_Asleep%2C_Where_Do_We_Go%3F.png",
  [normKey("Folklore")]: "https://upload.wikimedia.org/wikipedia/en/f/f8/Taylor_Swift_-_Folklore.png",
  [normKey("Renaissance")]: "https://upload.wikimedia.org/wikipedia/en/a/ad/Beyonc%C3%A9_-_Renaissance.png",
  [normKey("SOS")]: "https://upload.wikimedia.org/wikipedia/en/2/27/SZA_-_SOS.png",
  [normKey("Un Verano Sin Ti")]: "https://upload.wikimedia.org/wikipedia/en/6/60/Bad_Bunny_-_Un_Verano_Sin_Ti.png",
};

// Purge legacy art cache key on module load
try {
  localStorage.removeItem(OLD_ART_CACHE_KEY);
} catch (_) {}

/** In-memory mirror of persisted cover URLs keyed by album key. */
let artCache = {};
try {
  artCache = JSON.parse(localStorage.getItem(ART_CACHE_KEY) || "{}");
} catch (_) {
  artCache = {};
}

const fetchQueue = [];
const queuedKeys = new Set();
let isFetchingArt = false;
let onArtResolved = null;

/**
 * Registers a callback invoked when an async artwork lookup resolves.
 * @param {((key: string, url: string) => void) | null} cb
 * @returns {void}
 */
export function setArtResolvedCallback(cb) {
  onArtResolved = cb;
}

/**
 * Persists the cover URL cache to localStorage, ignoring quota errors.
 * @returns {void}
 */
function saveArtCache() {
  try {
    localStorage.setItem(ART_CACHE_KEY, JSON.stringify(artCache));
  } catch (_) {
    // Ignore storage quota errors gracefully
  }
}

/**
 * Returns the normalized title lookup key for an album.
 * @param {object} album
 * @returns {string}
 */
function getTitleKey(album) {
  return album?.titleKey || normKey(album?.title || "");
}

/**
 * Returns a verified cover URL if present, preferring composite title+artist
 * matches before falling back to title-only keys.
 * @param {object} album
 * @returns {string}
 */
export function getVerifiedCoverUrl(album) {
  if (!album) return "";
  const compositeKey = normKey(`${album.title || ""} ${album.artist || ""}`);
  if (compositeKey && VERIFIED_ORIGINAL_COVERS[compositeKey]) {
    return VERIFIED_ORIGINAL_COVERS[compositeKey];
  }
  return VERIFIED_ORIGINAL_COVERS[getTitleKey(album)] || "";
}

/**
 * Returns the best available cover URL from verified overrides or artCache.
 * @param {object} album
 * @returns {string}
 */
export function getCoverUrl(album) {
  if (!album) return "";
  const verified = getVerifiedCoverUrl(album);
  if (verified) return verified;
  return artCache[album.key] || "";
}

/**
 * Applies a resolved cover URL to matching grid/list sleeves and optional modal image.
 * @param {string} key
 * @param {string} url
 * @param {HTMLImageElement | null} [modalArtImg]
 * @param {string | null} [selectedKey]
 * @returns {void}
 */
export function applyArtToDOM(key, url, modalArtImg = null, selectedKey = null) {
  if (!url) return;
  document.querySelectorAll(`img[data-art-key="${key}"]`).forEach((img) => {
    const bindHandlers = () => {
      img.onerror = () => img.classList.remove("loaded");
      img.onload = () => img.classList.add("loaded");
    };
    if (img.getAttribute("src") !== url) {
      bindHandlers();
      img.src = url;
    } else {
      bindHandlers();
      if (img.complete && img.naturalWidth > 0) img.classList.add("loaded");
    }
  });

  if (modalArtImg && selectedKey === key) {
    modalArtImg.onerror = () => modalArtImg.classList.remove("loaded");
    modalArtImg.onload = () => modalArtImg.classList.add("loaded");
    modalArtImg.src = url;
    modalArtImg.classList.add("loaded");
  }
}

/**
 * Scores an iTunes search candidate against the target album metadata.
 * @param {object} item
 * @param {object} album
 * @returns {number}
 */
function scoreItunesCandidate(item, album) {
  if (!item || !item.artworkUrl100) return -1;
  const titleLower = String(item.collectionName || "").toLowerCase();
  const artistLower = String(item.artistName || "").toLowerCase();
  const albumLower = String(album.title || "").toLowerCase();
  const targetArtistLower = String(album.artist || "").toLowerCase();
  const titleKey = getTitleKey(album);

  let score = 0;
  if (normKey(item.collectionName || "") === titleKey) score += 50;
  else if (titleLower.includes(albumLower)) score += 25;

  if (artistLower.includes(targetArtistLower) || targetArtistLower.includes(artistLower)) {
    score += 30;
  }

  for (const term of EXCLUDE_ART_TERMS) {
    if (titleLower.includes(term) && !albumLower.includes(term)) {
      score -= 35;
    }
  }

  const releaseYear = item.releaseDate ? new Date(item.releaseDate).getUTCFullYear() : null;
  if (releaseYear && Math.abs(releaseYear - album.year) <= 2) {
    score += 15;
  }

  return score;
}

/**
 * JSONP fallback for iTunes album search when fetch/CORS is blocked.
 * @param {string} term
 * @returns {Promise<object | null>}
 */
function fetchItunesJsonp(term) {
  return new Promise((resolve) => {
    const cbName = `__itunesArtCb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const script = document.createElement("script");
    const timeout = setTimeout(() => {
      cleanup();
      resolve(null);
    }, 4500);

    function cleanup() {
      clearTimeout(timeout);
      if (cbName in window) delete window[cbName];
      if (script.parentNode) script.parentNode.removeChild(script);
    }

    window[cbName] = (data) => {
      cleanup();
      resolve(data);
    };

    script.onerror = () => {
      cleanup();
      resolve(null);
    };

    script.src = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=5&callback=${cbName}`;
    document.body.appendChild(script);
  });
}

/**
 * Drains the artwork lookup queue sequentially with a short rate-limit delay.
 * @returns {Promise<void>}
 */
async function processArtQueue() {
  if (isFetchingArt || fetchQueue.length === 0) return;
  isFetchingArt = true;

  try {
    while (fetchQueue.length > 0) {
      const album = fetchQueue.shift();
      queuedKeys.delete(album.key);

      try {
        const term = `${album.artist} ${album.title}`;
        let results = [];
        try {
          const res = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=5`
          );
          if (res.ok) {
            const data = await res.json();
            results = Array.isArray(data.results) ? data.results : [];
          }
        } catch (_) {
          const jsonpData = await fetchItunesJsonp(term);
          results = Array.isArray(jsonpData?.results) ? jsonpData.results : [];
        }

        let bestItem = null;
        let bestScore = -1;
        for (const item of results) {
          const s = scoreItunesCandidate(item, album);
          if (s > bestScore) {
            bestScore = s;
            bestItem = item;
          }
        }

        const rawUrl = bestItem?.artworkUrl100;
        const hiResUrl = rawUrl ? rawUrl.replace("100x100bb", "600x600bb") : null;
        if (hiResUrl) {
          artCache[album.key] = hiResUrl;
          saveArtCache();
          applyArtToDOM(album.key, hiResUrl);
          onArtResolved?.(album.key, hiResUrl);
        } else {
          artCache[album.key] = null;
          saveArtCache();
        }
      } catch (_) {
        artCache[album.key] = null;
        saveArtCache();
      }

      await new Promise((r) => setTimeout(r, 90));
    }
  } finally {
    isFetchingArt = false;
  }
}

/**
 * Enqueues an album for cover lookup if no verified cover is already mapped.
 * @param {object} album
 * @param {boolean} [prioritize=false]
 * @param {boolean} [force=false]
 * @returns {void}
 */
export function queueArtFetch(album, prioritize = false, force = false) {
  if (!album || getVerifiedCoverUrl(album)) return;
  if (!force && Object.prototype.hasOwnProperty.call(artCache, album.key)) {
    if (artCache[album.key]) {
      applyArtToDOM(album.key, artCache[album.key]);
      onArtResolved?.(album.key, artCache[album.key]);
    }
    return;
  }
  if (queuedKeys.has(album.key)) return;
  queuedKeys.add(album.key);
  if (prioritize) fetchQueue.unshift(album);
  else fetchQueue.push(album);
  processArtQueue();
}

/**
 * Clears in-memory and persisted cover lookup caches and pending queue entries.
 * @returns {void}
 */
export function clearArtCache() {
  artCache = {};
  queuedKeys.clear();
  fetchQueue.length = 0;
  try {
    localStorage.removeItem(ART_CACHE_KEY);
  } catch (_) {}
}

/**
 * Invalidates cached artwork for a single album and restores verified or refetched art.
 * @param {object} album
 * @returns {{ verified: boolean, url: string }}
 */
export function refetchAlbumArt(album) {
  if (!album) return { verified: false, url: "" };
  delete artCache[album.key];
  queuedKeys.delete(album.key);
  saveArtCache();

  const verifiedUrl = getVerifiedCoverUrl(album);
  if (verifiedUrl) {
    applyArtToDOM(album.key, verifiedUrl);
    return { verified: true, url: verifiedUrl };
  }
  queueArtFetch(album, true, true);
  return { verified: false, url: "" };
}

const TRACK_CACHE_PREFIX = "bordawax_album_details_v1_";
const TRACK_PILOT_SLUGS = new Set([
	"abbey-road-the-beatles",
	"revolver-the-beatles",
	"nevermind-nirvana",
	"the-queen-is-dead-the-smiths",
	"pet-sounds-the-beach-boys",
	"whats-going-on-marvin-gaye",
	"songs-in-the-key-of-life-stevie-wonder",
	"hunky-dory-david-bowie",
	
]);

const TRACK_SLUG_ALIASES = {
  "abbey-road": "abbey-road-the-beatles",
  "revolver": "revolver-the-beatles",
  "nevermind": "nevermind-nirvana",
  "the-queen-is-dead": "the-queen-is-dead-the-smiths",
  "pet-sounds": "pet-sounds-the-beach-boys",
  "whats-going-on": "whats-going-on-marvin-gaye",
  "songs-in-the-key-of-life": "songs-in-the-key-of-life-stevie-wonder",
  "hunky-dory": "hunky-dory-david-bowie",
};

/**
 * Resolves a catalog slug to its canonical track-detail filename slug.
 * @param {string} slug
 * @returns {string}
 */
function resolveTrackSlug(slug) {
  if (!slug) return "";
  return TRACK_SLUG_ALIASES[slug] || slug;
}

/**
 * Loads tracklist and personnel credits for pilot albums (currently Abbey Road).
 * Caches results in memory and localStorage, and remains safe if older array
 * entries exist in cache.
 * @param {object} album
 * @returns {Promise<{ tracks: Array, personnel: { musicians: Array, production: Array } | null }>}
 */
export async function getAlbumDetails(album) {
  if (!album) return { tracks: [], personnel: null };

  if (Array.isArray(album.tracks) && album.tracks.length > 0) {
    return { tracks: album.tracks, personnel: album.personnel || null };
  }

  const resolvedSlug = resolveTrackSlug(album.slug);
  if (!TRACK_PILOT_SLUGS.has(resolvedSlug)) {
    return { tracks: [], personnel: null };
  }

  const cacheKey = `${TRACK_CACHE_PREFIX}${resolvedSlug}`;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && Array.isArray(parsed.tracks)) {
        const personnel = parsed.personnel || null;
        album.tracks = parsed.tracks;
        album.personnel = personnel;
        return { tracks: parsed.tracks, personnel };
      }
      if (Array.isArray(parsed)) {
        const personnel = album.personnel || null;
        album.tracks = parsed;
        return { tracks: parsed, personnel };
      }
    }
  } catch (_) {
    // Ignore storage read errors
  }

  try {
    const res = await fetch(`./data/tracks/${resolvedSlug}.json`);
    if (!res.ok) return { tracks: [], personnel: null };

    const payload = await res.json();
    const details = {
      tracks: Array.isArray(payload?.tracks) ? payload.tracks : [],
      personnel: payload?.personnel || null,
    };

    album.tracks = details.tracks;
    album.personnel = details.personnel;

    try {
      localStorage.setItem(cacheKey, JSON.stringify(details));
    } catch (_) {
      // Ignore quota errors
    }

    return details;
  } catch (_) {
    return { tracks: [], personnel: null };
  }
}