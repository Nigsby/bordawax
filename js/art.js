/**
 * @fileoverview Cover art resolution, iTunes lookup queue, localStorage caching,
 * and album detail (tracklist + personnel) loader.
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
  [normKey("Blue Joni Mitchell")]: "./assets/covers/blue-joni-mitchell.jpg",
  [normKey("Is This It The Strokes")]: "./assets/covers/is-this-it-the-strokes.png",
  [normKey("(What's the Story) Morning Glory? Oasis")]: "./assets/covers/whats-the-story-morning-glory-oasis.jpg",
  [normKey("1989 (Taylor's Version) Taylor Swift")]: "./assets/covers/1989-taylors-version-taylor-swift.jpg",
  [normKey("21 Adele")]: "./assets/covers/21-adele.png",
  [normKey("3 Feet High and Rising De La Soul")]: "./assets/covers/3-feet-high-and-rising-de-la-soul.jpg",
  [normKey("A Love Supreme John Coltrane")]: "./assets/covers/a-love-supreme-john-coltrane.jpg",
  [normKey("A Seat at the Table Solange")]: "./assets/covers/a-seat-at-the-table-solange.jpg",
  [normKey("After the Gold Rush Neil Young")]: "./assets/covers/after-the-gold-rush-neil-young.jpg",
  [normKey("Aja Steely Dan")]: "./assets/covers/aja-steely-dan.jpg",
  [normKey("All Eyez on Me 2Pac")]: "./assets/covers/all-eyez-on-me-2pac.jpg",
  [normKey("AM Arctic Monkeys")]: "./assets/covers/am-arctic-monkeys.jpg",
  [normKey("American Idiot Green Day")]: "./assets/covers/american-idiot-green-day.jpg",
  [normKey("Anti Rihanna")]: "./assets/covers/anti-rihanna.jpg",
  [normKey("Appetite for Destruction Guns N' Roses")]: "./assets/covers/appetite-for-destruction-guns-n-roses.jpg",
  [normKey("Aquemini Outkast")]: "./assets/covers/aquemini-outkast.jpg",
  [normKey("Are You Experienced The Jimi Hendrix Experience")]: "./assets/covers/are-you-experienced-the-jimi-hendrix-experience.jpg",
  [normKey("Astral Weeks Van Morrison")]: "./assets/covers/astral-weeks-van-morrison.jpg",
  [normKey("Astroworld Travis Scott")]: "./assets/covers/astroworld-travis-scott.jpg",
  [normKey("Automatic for the People R.E.M.")]: "./assets/covers/automatic-for-the-people-r-e-m.jpg",
  [normKey("Back in Black AC/DC")]: "./assets/covers/back-in-black-ac-dc.jpg",
  [normKey("Back to Black Amy Winehouse")]: "./assets/covers/back-to-black-amy-winehouse.png",
  [normKey("Baduizm Erykah Badu")]: "./assets/covers/baduizm-erykah-badu.jpg",
  [normKey("Beggars Banquet The Rolling Stones")]: "./assets/covers/beggars-banquet-the-rolling-stones.jpg",
  [normKey("Beyoncé Beyoncé")]: "./assets/covers/beyonce-beyonce.jpg",
  [normKey("Bitches Brew Miles Davis")]: "./assets/covers/bitches-brew-miles-davis.jpg",
  [normKey("Blonde Frank Ocean")]: "./assets/covers/blonde-frank-ocean.jpg",
  [normKey("Blonde on Blonde Bob Dylan")]: "./assets/covers/blonde-on-blonde-bob-dylan.jpg",
  [normKey("Blood on the Tracks Bob Dylan")]: "./assets/covers/blood-on-the-tracks-bob-dylan.jpg",
  [normKey("Blue Lines Massive Attack")]: "./assets/covers/blue-lines-massive-attack.jpg",
  [normKey("Body Talk Robyn")]: "./assets/covers/body-talk-robyn.jpg",
  [normKey("Born to Run Bruce Springsteen")]: "./assets/covers/born-to-run-bruce-springsteen.jpg",
  [normKey("Channel Orange Frank Ocean")]: "./assets/covers/channel-orange-frank-ocean.jpg",
  [normKey("Closer Joy Division")]: "./assets/covers/closer-joy-division.jpg",
  [normKey("Confessions Usher")]: "./assets/covers/confessions-usher.jpg",
  [normKey("Control Janet Jackson")]: "./assets/covers/control-janet-jackson.jpg",
  [normKey("Cross Justice")]: "./assets/covers/cross-justice.jpg",
  [normKey("Daydream Nation Sonic Youth")]: "./assets/covers/daydream-nation-sonic-youth.jpg",
  [normKey("Definitely Maybe Oasis")]: "./assets/covers/definitely-maybe-oasis.jpg",
  [normKey("Different Class Pulp")]: "./assets/covers/different-class-pulp.jpg",
  [normKey("Discovery Daft Punk")]: "./assets/covers/discovery-daft-punk.jpg",
  [normKey("Disintegration The Cure")]: "./assets/covers/disintegration-the-cure.jpg",
  [normKey("Dog Man Star Suede")]: "./assets/covers/dog-man-star-suede.jpg",
  [normKey("Doggystyle Snoop Doggy Dogg")]: "./assets/covers/doggystyle-snoop-dogg.jpg",
  [normKey("Doolittle Pixies")]: "./assets/covers/doolittle-pixies.jpg",
  [normKey("Dry PJ Harvey")]: "./assets/covers/dry-pj-harvey.jpg",
  [normKey("Dummy Portishead")]: "./assets/covers/dummy-portishead.jpg",
  [normKey("Dusty in Memphis Dusty Springfield")]: "./assets/covers/dusty-in-memphis-dusty-springfield.jpg",
  [normKey("Electric Ladyland The Jimi Hendrix Experience")]: "./assets/covers/electric-ladyland-the-jimi-hendrix-experience.jpg",
  [normKey("Enter the Wu-Tang (36 Chambers) Wu-Tang Clan")]: "./assets/covers/enter-the-wu-tang-36-chambers-wu-tang-clan.jpg",
  [normKey("Exile in Guyville Liz Phair")]: "./assets/covers/exile-in-guyville-liz-phair.jpg",
  [normKey("Exile on Main St. The Rolling Stones")]: "./assets/covers/exile-on-main-st-the-rolling-stones.jpg",
  [normKey("Exodus Bob Marley and the Wailers")]: "./assets/covers/exodus-bob-marley-and-the-wailers.jpg",
  [normKey("Flower Boy Tyler, the Creator")]: "./assets/covers/flower-boy-tyler-the-creator.jpg",
  [normKey("Folklore Taylor Swift")]: "./assets/covers/folklore-taylor-swift.png",
  [normKey("Forever Changes Love")]: "./assets/covers/forever-changes-love.jpg",
  [normKey("Franz Ferdinand Franz Ferdinand")]: "./assets/covers/franz-ferdinand-franz-ferdinand.jpg",
  [normKey("Fun House The Stooges")]: "./assets/covers/fun-house-the-stooges.jpg",
  [normKey("Funeral Arcade Fire")]: "./assets/covers/funeral-arcade-fire.jpg",
  [normKey("Get Rich or Die Tryin' 50 Cent")]: "./assets/covers/get-rich-or-die-tryin-50-cent.jpg",
  [normKey("Golden Hour Kacey Musgraves")]: "./assets/covers/golden-hour-kacey-musgraves.jpg",
  [normKey("good kid, m.A.A.d city Kendrick Lamar")]: "./assets/covers/good-kid-m-a-a-d-city-kendrick-lamar.jpg",
  [normKey("Goodbye Yellow Brick Road Elton John")]: "./assets/covers/goodbye-yellow-brick-road-elton-john.jpg",
  [normKey("Graceland Paul Simon")]: "./assets/covers/graceland-paul-simon.jpg",
  [normKey("Harvest Neil Young")]: "./assets/covers/harvest-neil-young.jpg",
  [normKey("Hatful of Hollow The Smiths")]: "./assets/covers/hatful-of-hollow-the-smiths.jpg",
  [normKey("Heroes David Bowie")]: "./assets/covers/heroes-david-bowie.jpg",
  [normKey("Highway 61 Revisited Bob Dylan")]: "./assets/covers/highway-61-revisited-bob-dylan.jpg",
  [normKey("Homogenic Björk")]: "./assets/covers/homogenic-bjork.jpg",
  [normKey("Horses Patti Smith")]: "./assets/covers/horses-patti-smith.jpg",
  [normKey("Hotel California Eagles")]: "./assets/covers/hotel-california-eagles.jpg",
  [normKey("Hounds of Love Kate Bush")]: "./assets/covers/hounds-of-love-kate-bush.jpg",
  [normKey("I Never Loved a Man the Way I Love You Aretha Franklin")]: "./assets/covers/i-never-loved-a-man-the-way-i-love-you-aretha-franklin.jpg",
  [normKey("I Put a Spell on You Nina Simone")]: "./assets/covers/i-put-a-spell-on-you-nina-simone.jpg",
  [normKey("Illmatic Nas")]: "./assets/covers/illmatic-nas.jpg",
  [normKey("In Rainbows Radiohead")]: "./assets/covers/in-rainbows-radiohead.jpg",
  [normKey("In the Aeroplane Over the Sea Neutral Milk Hotel")]: "./assets/covers/in-the-aeroplane-over-the-sea-neutral-milk-hotel.jpg",
  [normKey("Innervisions Stevie Wonder")]: "./assets/covers/innervisions-stevie-wonder.jpg",
  [normKey("It Takes a Nation of Millions to Hold Us Back Public Enemy")]: "./assets/covers/it-takes-a-nation-of-millions-to-hold-us-back-public-enemy.jpg",
  [normKey("Jagged Little Pill Alanis Morissette")]: "./assets/covers/jagged-little-pill-alanis-morissette.jpg",
  [normKey("John Lennon/Plastic Ono Band John Lennon")]: "./assets/covers/john-lennon-plastic-ono-band-john-lennon.jpg",
  [normKey("Kid A Radiohead")]: "./assets/covers/kid-a-radiohead.png",
  [normKey("Kind of Blue Miles Davis")]: "./assets/covers/kind-of-blue-miles-davis.jpg",
  [normKey("Lady Soul Aretha Franklin")]: "./assets/covers/lady-soul-aretha-franklin.jpg",
  [normKey("Led Zeppelin II Led Zeppelin")]: "./assets/covers/led-zeppelin-ii-led-zeppelin.jpg",
  [normKey("Led Zeppelin IV Led Zeppelin")]: "./assets/covers/led-zeppelin-iv-led-zeppelin.jpg",
  [normKey("Lemonade Beyoncé")]: "./assets/covers/lemonade-beyonce.png",
  [normKey("Let England Shake PJ Harvey")]: "./assets/covers/let-england-shake-pj-harvey.jpg",
  [normKey("Let It Bleed The Rolling Stones")]: "./assets/covers/let-it-bleed-the-rolling-stones.jpg",
  [normKey("Like a Prayer Madonna")]: "./assets/covers/like-a-prayer-madonna.jpg",
  [normKey("Listen Without Prejudice Vol. 1 George Michael")]: "./assets/covers/listen-without-prejudice-vol-1-george-michael.jpg",
  [normKey("Live at the Apollo James Brown")]: "./assets/covers/live-at-the-apollo-james-brown.jpg",
  [normKey("London Calling The Clash")]: "./assets/covers/london-calling-the-clash.jpg",
  [normKey("Love Deluxe Sade")]: "./assets/covers/love-deluxe-sade.jpg",
  [normKey("Loveless My Bloody Valentine")]: "./assets/covers/loveless-my-bloody-valentine.png",
  [normKey("Low David Bowie")]: "./assets/covers/low-david-bowie.jpg",
  [normKey("Lust for Life Iggy Pop")]: "./assets/covers/lust-for-life-iggy-pop.jpg",
  [normKey("Marquee Moon Television")]: "./assets/covers/marquee-moon-television.jpg",
  [normKey("Master of Puppets Metallica")]: "./assets/covers/master-of-puppets-metallica.jpg",
  [normKey("Meat Is Murder The Smiths")]: "./assets/covers/meat-is-murder-the-smiths.jpg",
  [normKey("Melodrama Lorde")]: "./assets/covers/melodrama-lorde.jpg",
  [normKey("Mezzanine Massive Attack")]: "./assets/covers/mezzanine-massive-attack.jpg",
  [normKey("Music for the Masses Depeche Mode")]: "./assets/covers/music-for-the-masses-depeche-mode.jpg",
  [normKey("My Aim Is True Elvis Costello")]: "./assets/covers/my-aim-is-true-elvis-costello.jpg",
  [normKey("My Beautiful Dark Twisted Fantasy Kanye West")]: "./assets/covers/my-beautiful-dark-twisted-fantasy-kanye-west.jpg",
  [normKey("My Life Mary J. Blige")]: "./assets/covers/my-life-mary-j-blige.jpg",
  [normKey("My Life in the Bush of Ghosts Brian Eno & David Byrne")]: "./assets/covers/my-life-in-the-bush-of-ghosts-brian-eno-david-byrne.jpg",
  [normKey("Never Mind the Bollocks, Here's the Sex Pistols Sex Pistols")]: "./assets/covers/never-mind-the-bollocks-heres-the-sex-pistols-sex-pistols.png",
  [normKey("Norman Fucking Rockwell! Lana Del Rey")]: "./assets/covers/norman-fucking-rockwell-lana-del-rey.jpg",
  [normKey("Off the Wall Michael Jackson")]: "./assets/covers/off-the-wall-michael-jackson.jpg",
  [normKey("OK Computer Radiohead")]: "./assets/covers/ok-computer-radiohead.png",
  [normKey("Origin of Symmetry Muse")]: "./assets/covers/origin-of-symmetry-muse.jpg",
  [normKey("Paid in Full Eric B. & Rakim")]: "./assets/covers/paid-in-full-eric-b-rakim.jpg",
  [normKey("Paranoid Black Sabbath")]: "./assets/covers/paranoid-black-sabbath.jpg",
  [normKey("Parklife Blur")]: "./assets/covers/parklife-blur.jpg",
  [normKey("Paul's Boutique Beastie Boys")]: "./assets/covers/pauls-boutique-beastie-boys.jpg",
  [normKey("Pink Moon Nick Drake")]: "./assets/covers/pink-moon-nick-drake.jpg",
  [normKey("Psychocandy The Jesus and Mary Chain")]: "./assets/covers/psychocandy-the-jesus-and-mary-chain.jpg",
  [normKey("Pure Heroine Lorde")]: "./assets/covers/pure-heroine-lorde.jpg",
  [normKey("Purple Rain Prince and the Revolution")]: "./assets/covers/purple-rain-prince-and-the-revolution.jpg",
  [normKey("Rage Against the Machine Rage Against the Machine")]: "./assets/covers/rage-against-the-machine-rage-against-the-machine.jpg",
  [normKey("Ramones Ramones")]: "./assets/covers/ramones-ramones.jpg",
  [normKey("Raw Power Iggy and the Stooges")]: "./assets/covers/raw-power-iggy-and-the-stooges.jpg",
  [normKey("Ready to Die The Notorious B.I.G.")]: "./assets/covers/ready-to-die-the-notorious-b-i-g.jpg",
  [normKey("Reasonable Doubt Jay-Z")]: "./assets/covers/reasonable-doubt-jay-z.jpg",
  [normKey("Remain in Light Talking Heads")]: "./assets/covers/remain-in-light-talking-heads.jpg",
  [normKey("Renaissance Beyoncé")]: "./assets/covers/renaissance-beyonce.png",
  [normKey("Rubber Soul The Beatles")]: "./assets/covers/rubber-soul-the-beatles.jpg",
  [normKey("Rumours Fleetwood Mac")]: "./assets/covers/rumours-fleetwood-mac.png",
  [normKey("Screamadelica Primal Scream")]: "./assets/covers/screamadelica-primal-scream.jpg",
  [normKey("Sgt. Pepper's Lonely Hearts Club Band The Beatles")]: "./assets/covers/sgt-peppers-lonely-hearts-club-band-the-beatles.jpg",
  [normKey("Sign o' the Times Prince")]: "./assets/covers/sign-o-the-times-prince.jpg",
  [normKey("Silent Alarm Bloc Party")]: "./assets/covers/silent-alarm-bloc-party.jpg",
  [normKey("Since I Left You The Avalanches")]: "./assets/covers/since-i-left-you-the-avalanches.jpg",
  [normKey("Slanted and Enchanted Pavement")]: "./assets/covers/slanted-and-enchanted-pavement.jpg",
  [normKey("SOS SZA")]: "./assets/covers/sos-sza.jpg",
  [normKey("Sound of Silver LCD Soundsystem")]: "./assets/covers/sound-of-silver-lcd-soundsystem.jpg",
  [normKey("Stankonia Outkast")]: "./assets/covers/stankonia-outkast.jpg",
  [normKey("Star Time James Brown")]: "./assets/covers/star-time-james-brown.jpg",
  [normKey("Station to Station David Bowie")]: "./assets/covers/station-to-station-david-bowie.jpg",
  [normKey("Straight Outta Compton N.W.A")]: "./assets/covers/straight-outta-compton-n-w-a.jpg",
  [normKey("Supa Dupa Fly Missy Elliott")]: "./assets/covers/supa-dupa-fly-missy-elliott.jpg",
  [normKey("Super Fly Curtis Mayfield")]: "./assets/covers/super-fly-curtis-mayfield.jpg",
  [normKey("Tago Mago Can")]: "./assets/covers/tago-mago-can.jpg",
  [normKey("Take Care Drake")]: "./assets/covers/take-care-drake.jpg",
  [normKey("Talking Book Stevie Wonder")]: "./assets/covers/talking-book-stevie-wonder.jpg",
  [normKey("Tapestry Carole King")]: "./assets/covers/tapestry-carole-king.jpg",
  [normKey("The Band The Band")]: "./assets/covers/the-band-the-band.jpg",
  [normKey("The Beatles (White Album) The Beatles")]: "./assets/covers/the-beatles-white-album-the-beatles.jpg",
  [normKey("The Bends Radiohead")]: "./assets/covers/the-bends-radiohead.jpg",
  [normKey("The Blueprint Jay-Z")]: "./assets/covers/the-blueprint-jay-z.jpg",
  [normKey("The Blueprint 2 Jay-Z")]: "./assets/covers/the-blueprint-2-jay-z.jpg",
  [normKey("The Chronic Dr. Dre")]: "./assets/covers/the-chronic-dr-dre.jpg",
  [normKey("The College Dropout Kanye West")]: "./assets/covers/the-college-dropout-kanye-west.jpg",
  [normKey("The Dark Side of the Moon Pink Floyd")]: "./assets/covers/the-dark-side-of-the-moon-pink-floyd.jpg",
  [normKey("The Doors The Doors")]: "./assets/covers/the-doors-the-doors.jpg",
  [normKey("The Downward Spiral Nine Inch Nails")]: "./assets/covers/the-downward-spiral-nine-inch-nails.jpg",
  [normKey("The Fame Monster Lady Gaga")]: "./assets/covers/the-fame-monster-lady-gaga.jpg",
  [normKey("The Freewheelin' Bob Dylan Bob Dylan")]: "./assets/covers/the-freewheelin-bob-dylan-bob-dylan.jpg",
  [normKey("The Great Twenty-Eight Chuck Berry")]: "./assets/covers/the-great-twenty-eight-chuck-berry.jpg",
  [normKey("The Holy Bible Manic Street Preachers")]: "./assets/covers/the-holy-bible-manic-street-preachers.jpg",
  [normKey("The Joshua Tree U2")]: "./assets/covers/the-joshua-tree-u2.png",
  [normKey("The Libertines The Libertines")]: "./assets/covers/the-libertines-the-libertines.jpg",
  [normKey("The Low End Theory A Tribe Called Quest")]: "./assets/covers/the-low-end-theory-a-tribe-called-quest.jpg",
  [normKey("The Marshall Mathers LP Eminem")]: "./assets/covers/the-marshall-mathers-lp-eminem.jpg",
  [normKey("The Miseducation of Lauryn Hill Lauryn Hill")]: "./assets/covers/the-miseducation-of-lauryn-hill-lauryn-hill.jpg",
  [normKey("The Modern Lovers The Modern Lovers")]: "./assets/covers/the-modern-lovers-the-modern-lovers.jpg",
  [normKey("The Rise and Fall of Ziggy Stardust and the Spiders from Mars David Bowie")]: "./assets/covers/the-rise-and-fall-of-ziggy-stardust-and-the-spiders-from-mars-david-bowie.jpg",
  [normKey("The Stone Roses The Stone Roses")]: "./assets/covers/the-stone-roses-the-stone-roses.jpg",
  [normKey("The Sun Sessions Elvis Presley")]: "./assets/covers/the-sun-sessions-elvis-presley.jpg",
  [normKey("The Velvet Underground & Nico The Velvet Underground and Nico")]: "./assets/covers/the-velvet-underground-nico-the-velvet-underground-and-nico.jpg",
  [normKey("The Wall Pink Floyd")]: "./assets/covers/the-wall-pink-floyd.jpg",
  [normKey("There's a Riot Goin' On Sly and the Family Stone")]: "./assets/covers/theres-a-riot-goin-on-sly-and-the-family-stone.jpg",
  [normKey("Thriller Michael Jackson")]: "./assets/covers/thriller-michael-jackson.png",
  [normKey("To Pimp a Butterfly Kendrick Lamar")]: "./assets/covers/to-pimp-a-butterfly-kendrick-lamar.png",
  [normKey("Trans-Europe Express Kraftwerk")]: "./assets/covers/trans-europe-express-kraftwerk.jpg",
  [normKey("Turn on the Bright Lights Interpol")]: "./assets/covers/turn-on-the-bright-lights-interpol.jpg",
  [normKey("Un Verano Sin Ti Bad Bunny")]: "./assets/covers/un-verano-sin-ti-bad-bunny.png",
  [normKey("Unknown Pleasures Joy Division")]: "./assets/covers/unknown-pleasures-joy-division.jpg",
  [normKey("Untrue Burial")]: "./assets/covers/untrue-burial.jpg",
  [normKey("Up the Bracket The Libertines")]: "./assets/covers/up-the-bracket-the-libertines.jpg",
  [normKey("Voodoo D'Angelo")]: "./assets/covers/voodoo-d-angelo.jpg",
  [normKey("Whatever People Say I Am, That's What I'm Not Arctic Monkeys")]: "./assets/covers/whatever-people-say-i-am-that-s-what-i-m-not-arctic-monkeys.jpg",
  [normKey("When We All Fall Asleep, Where Do We Go? Billie Eilish")]: "./assets/covers/when-we-all-fall-asleep-where-do-we-go-billie-eilish.jpg",
  [normKey("Who's Next The Who")]: "./assets/covers/whos-next-the-who.jpg",
  [normKey("At San Quentin Johnny Cash")]: "./assets/covers/at-san-quentin-johnny-cash.jpg",
  [normKey("The Boatman's Call Nick Cave and the Bad Seeds")]: "./assets/covers/the-boatmans-call-nick-cave-and-the-bad-seeds.jpg",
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
 * Returns a verified cover URL if present: the album's catalogue cover (R2, from
 * /api/catalog) first, then the static covers, preferring composite title+artist
 * matches before falling back to title-only keys.
 * @param {object} album
 * @returns {string}
 */
export function getVerifiedCoverUrl(album) {
  if (!album) return "";
  if (album.cover) return album.cover;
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
 * Returns the small (250 px) cover for grids, tables and lists: the album's catalogue
 * thumbnail when it has one, else the full cover from getCoverUrl().
 * @param {object} album
 * @returns {string}
 */
export function getThumbUrl(album) {
  return album?.thumb || getCoverUrl(album);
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
  // Sleeves already showing their catalogue thumbnail keep it (opening the modal passes the full cover).
  document.querySelectorAll(`img[data-art-key="${key}"]:not([data-thumb])`).forEach((img) => {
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

const TRACK_CACHE_PREFIX = "bordawax_album_details_v1_";
const TRACK_SLUGS = new Set([
  "abbey-road-the-beatles",
  "revolver-the-beatles",
  "nevermind-nirvana",
  "the-queen-is-dead-the-smiths",
  "pet-sounds-the-beach-boys",
  "whats-going-on-marvin-gaye",
  "songs-in-the-key-of-life-stevie-wonder",
  "hunky-dory-david-bowie",
  "blue-joni-mitchell",
  "is-this-it-the-strokes",
  "1989-taylors-version-taylor-swift",
  "21-adele",
  "3-feet-high-and-rising-de-la-soul",
  "a-love-supreme-john-coltrane",
  "a-seat-at-the-table-solange",
  "after-the-gold-rush-neil-young",
  "aja-steely-dan",
  "all-eyez-on-me-2pac",
  "am-arctic-monkeys",
  "american-idiot-green-day",
  "anti-rihanna",
  "appetite-for-destruction-guns-n-roses",
  "aquemini-outkast",
  "astral-weeks-van-morrison",
  "astroworld-travis-scott",
  "automatic-for-the-people-r-e-m",
  "back-in-black-ac-dc",
  "back-to-black-amy-winehouse",
  "baduizm-erykah-badu",
  "beggars-banquet-the-rolling-stones",
  "bitches-brew-miles-davis",
  "blonde-frank-ocean",
  "blonde-on-blonde-bob-dylan",
  "blood-on-the-tracks-bob-dylan",
  "blue-lines-massive-attack",
  "body-talk-robyn",
  "born-to-run-bruce-springsteen",
  "channel-orange-frank-ocean",
  "closer-joy-division",
  "confessions-usher",
  "control-janet-jackson",
  "cross-justice",
  "daydream-nation-sonic-youth",
  "definitely-maybe-oasis",
  "different-class-pulp",
  "discovery-daft-punk",
  "disintegration-the-cure",
  "dog-man-star-suede",
  "doggystyle-snoop-dogg",
  "doolittle-pixies",
  "dry-pj-harvey",
  "dummy-portishead",
  "dusty-in-memphis-dusty-springfield",
  "electric-ladyland-the-jimi-hendrix-experience",
  "enter-the-wu-tang-36-chambers-wu-tang-clan",
  "exile-in-guyville-liz-phair",
  "exile-on-main-st-the-rolling-stones",
  "exodus-bob-marley-and-the-wailers",
  "flower-boy-tyler-the-creator",
  "folklore-taylor-swift",
  "forever-changes-love",
  "franz-ferdinand-franz-ferdinand",
  "fun-house-the-stooges",
  "funeral-arcade-fire",
  "golden-hour-kacey-musgraves",
  "good-kid-m-a-a-d-city-kendrick-lamar",
  "goodbye-yellow-brick-road-elton-john",
  "graceland-paul-simon",
  "harvest-neil-young",
  "hatful-of-hollow-the-smiths",
  "heroes-david-bowie",
  "highway-61-revisited-bob-dylan",
  "homogenic-bjork",
  "horses-patti-smith",
  "hotel-california-eagles",
  "hounds-of-love-kate-bush",
  "i-never-loved-a-man-the-way-i-love-you-aretha-franklin",
  "i-put-a-spell-on-you-nina-simone",
  "illmatic-nas",
  "in-rainbows-radiohead",
  "in-the-aeroplane-over-the-sea-neutral-milk-hotel",
  "innervisions-stevie-wonder",
  "it-takes-a-nation-of-millions-to-hold-us-back-public-enemy",
  "jagged-little-pill-alanis-morissette",
  "john-lennon-plastic-ono-band-john-lennon",
  "kid-a-radiohead",
  "kind-of-blue-miles-davis",
  "lady-soul-aretha-franklin",
  "led-zeppelin-ii-led-zeppelin",
  "led-zeppelin-iv-led-zeppelin",
  "lemonade-beyonce",
  "let-england-shake-pj-harvey",
  "let-it-bleed-the-rolling-stones",
  "like-a-prayer-madonna",
  "listen-without-prejudice-vol-1-george-michael",
  "live-at-the-apollo-james-brown",
  "london-calling-the-clash",
  "love-deluxe-sade",
  "loveless-my-bloody-valentine",
  "low-david-bowie",
  "lust-for-life-iggy-pop",
  "marquee-moon-television",
  "master-of-puppets-metallica",
  "meat-is-murder-the-smiths",
  "melodrama-lorde",
  "mezzanine-massive-attack",
  "music-for-the-masses-depeche-mode",
  "my-aim-is-true-elvis-costello",
  "my-life-in-the-bush-of-ghosts-brian-eno-david-byrne",
  "my-life-mary-j-blige",
  "never-mind-the-bollocks-heres-the-sex-pistols-sex-pistols",
  "norman-fucking-rockwell-lana-del-rey",
  "off-the-wall-michael-jackson",
  "ok-computer-radiohead",
  "origin-of-symmetry-muse",
  "paid-in-full-eric-b-rakim",
  "paranoid-black-sabbath",
  "parklife-blur",
  "pauls-boutique-beastie-boys",
  "pink-moon-nick-drake",
  "psychocandy-the-jesus-and-mary-chain",
  "pure-heroine-lorde",
  "purple-rain-prince-and-the-revolution",
  "rage-against-the-machine-rage-against-the-machine",
  "ramones-ramones",
  "raw-power-iggy-and-the-stooges",
  "ready-to-die-the-notorious-b-i-g",
  "reasonable-doubt-jay-z",
  "remain-in-light-talking-heads",
  "renaissance-beyonce",
  "rubber-soul-the-beatles",
  "rumours-fleetwood-mac",
  "screamadelica-primal-scream",
  "sgt-peppers-lonely-hearts-club-band-the-beatles",
  "sign-o-the-times-prince",
  "silent-alarm-bloc-party",
  "since-i-left-you-the-avalanches",
  "slanted-and-enchanted-pavement",
  "sos-sza",
  "sound-of-silver-lcd-soundsystem",
  "stankonia-outkast",
  "star-time-james-brown",
  "station-to-station-david-bowie",
  "straight-outta-compton-n-w-a",
  "super-fly-curtis-mayfield",
  "tago-mago-can",
  "take-care-drake",
  "talking-book-stevie-wonder",
  "tapestry-carole-king",
  "the-band-the-band",
  "the-beatles-white-album-the-beatles",
  "the-bends-radiohead",
  "the-blueprint-jay-z",
  "the-college-dropout-kanye-west",
  "the-dark-side-of-the-moon-pink-floyd",
  "the-doors-the-doors",
  "the-downward-spiral-nine-inch-nails",
  "the-fame-monster-lady-gaga",
  "the-freewheelin-bob-dylan-bob-dylan",
  "the-great-twenty-eight-chuck-berry",
  "the-holy-bible-manic-street-preachers",
  "the-joshua-tree-u2",
  "the-libertines-the-libertines",
  "the-low-end-theory-a-tribe-called-quest",
  "the-marshall-mathers-lp-eminem",
  "the-miseducation-of-lauryn-hill-lauryn-hill",
  "the-modern-lovers-the-modern-lovers",
  "the-rise-and-fall-of-ziggy-stardust-and-the-spiders-from-mars-david-bowie",
  "the-stone-roses-the-stone-roses",
  "the-sun-sessions-elvis-presley",
  "the-velvet-underground-nico-the-velvet-underground-and-nico",
  "the-wall-pink-floyd",
  "theres-a-riot-goin-on-sly-and-the-family-stone",
  "thriller-michael-jackson",
  "to-pimp-a-butterfly-kendrick-lamar",
  "trans-europe-express-kraftwerk",
  "turn-on-the-bright-lights-interpol",
  "un-verano-sin-ti-bad-bunny",
  "unknown-pleasures-joy-division",
  "untrue-burial",
  "up-the-bracket-the-libertines",
  "voodoo-d-angelo",
  "whatever-people-say-i-am-that-s-what-i-m-not-arctic-monkeys",
  "whats-the-story-morning-glory-oasis",
  "when-we-all-fall-asleep-where-do-we-go-billie-eilish",
  "whos-next-the-who",
  "are-you-experienced-the-jimi-hendrix-experience",
  "beyonce-beyonce",
  "get-rich-or-die-tryin-50-cent",
  "my-beautiful-dark-twisted-fantasy-kanye-west",
  "supa-dupa-fly-missy-elliott",
  "the-blueprint-2-jay-z",
  "the-chronic-dr-dre",
  "at-san-quentin-johnny-cash",
  "the-boatmans-call-nick-cave-and-the-bad-seeds",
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
  "blue": "blue-joni-mitchell",
  "is-this-it": "is-this-it-the-strokes",
  "1989-taylors-version": "1989-taylors-version-taylor-swift",
  "21": "21-adele",
  "3-feet-high-and-rising": "3-feet-high-and-rising-de-la-soul",
  "a-love-supreme": "a-love-supreme-john-coltrane",
  "a-seat-at-the-table": "a-seat-at-the-table-solange",
  "after-the-gold-rush": "after-the-gold-rush-neil-young",
  "aja": "aja-steely-dan",
  "all-eyez-on-me": "all-eyez-on-me-2pac",
  "am": "am-arctic-monkeys",
  "american-idiot": "american-idiot-green-day",
  "anti": "anti-rihanna",
  "appetite-for-destruction": "appetite-for-destruction-guns-n-roses",
  "aquemini": "aquemini-outkast",
  "astral-weeks": "astral-weeks-van-morrison",
  "astroworld": "astroworld-travis-scott",
  "automatic-for-the-people": "automatic-for-the-people-r-e-m",
  "back-in-black": "back-in-black-ac-dc",
  "back-to-black": "back-to-black-amy-winehouse",
  "baduizm": "baduizm-erykah-badu",
  "beggars-banquet": "beggars-banquet-the-rolling-stones",
  "bitches-brew": "bitches-brew-miles-davis",
  "blonde": "blonde-frank-ocean",
  "blonde-on-blonde": "blonde-on-blonde-bob-dylan",
  "blood-on-the-tracks": "blood-on-the-tracks-bob-dylan",
  "blue-lines": "blue-lines-massive-attack",
  "body-talk": "body-talk-robyn",
  "born-to-run": "born-to-run-bruce-springsteen",
  "channel-orange": "channel-orange-frank-ocean",
  "closer": "closer-joy-division",
  "confessions": "confessions-usher",
  "control": "control-janet-jackson",
  "cross": "cross-justice",
  "daydream-nation": "daydream-nation-sonic-youth",
  "definitely-maybe": "definitely-maybe-oasis",
  "different-class": "different-class-pulp",
  "discovery": "discovery-daft-punk",
  "disintegration": "disintegration-the-cure",
  "dog-man-star": "dog-man-star-suede",
  "doggystyle": "doggystyle-snoop-dogg",
  "doolittle": "doolittle-pixies",
  "dry": "dry-pj-harvey",
  "dummy": "dummy-portishead",
  "dusty-in-memphis": "dusty-in-memphis-dusty-springfield",
  "electric-ladyland": "electric-ladyland-the-jimi-hendrix-experience",
  "enter-the-wu-tang-36-chambers": "enter-the-wu-tang-36-chambers-wu-tang-clan",
  "exile-in-guyville": "exile-in-guyville-liz-phair",
  "exile-on-main-st": "exile-on-main-st-the-rolling-stones",
  "exodus": "exodus-bob-marley-and-the-wailers",
  "flower-boy": "flower-boy-tyler-the-creator",
  "folklore": "folklore-taylor-swift",
  "forever-changes": "forever-changes-love",
  "franz-ferdinand": "franz-ferdinand-franz-ferdinand",
  "fun-house": "fun-house-the-stooges",
  "funeral": "funeral-arcade-fire",
  "golden-hour": "golden-hour-kacey-musgraves",
  "good-kid-m-a-a-d-city": "good-kid-m-a-a-d-city-kendrick-lamar",
  "goodbye-yellow-brick-road": "goodbye-yellow-brick-road-elton-john",
  "graceland": "graceland-paul-simon",
  "harvest": "harvest-neil-young",
  "hatful-of-hollow": "hatful-of-hollow-the-smiths",
  "heroes": "heroes-david-bowie",
  "highway-61-revisited": "highway-61-revisited-bob-dylan",
  "homogenic": "homogenic-bjork",
  "horses": "horses-patti-smith",
  "hotel-california": "hotel-california-eagles",
  "hounds-of-love": "hounds-of-love-kate-bush",
  "i-never-loved-a-man-the-way-i-love-you": "i-never-loved-a-man-the-way-i-love-you-aretha-franklin",
  "i-put-a-spell-on-you": "i-put-a-spell-on-you-nina-simone",
  "illmatic": "illmatic-nas",
  "in-rainbows": "in-rainbows-radiohead",
  "in-the-aeroplane-over-the-sea": "in-the-aeroplane-over-the-sea-neutral-milk-hotel",
  "innervisions": "innervisions-stevie-wonder",
  "it-takes-a-nation-of-millions-to-hold-us-back": "it-takes-a-nation-of-millions-to-hold-us-back-public-enemy",
  "jagged-little-pill": "jagged-little-pill-alanis-morissette",
  "john-lennon-plastic-ono-band": "john-lennon-plastic-ono-band-john-lennon",
  "kid-a": "kid-a-radiohead",
  "kind-of-blue": "kind-of-blue-miles-davis",
  "lady-soul": "lady-soul-aretha-franklin",
  "led-zeppelin-ii": "led-zeppelin-ii-led-zeppelin",
  "led-zeppelin-iv": "led-zeppelin-iv-led-zeppelin",
  "lemonade": "lemonade-beyonce",
  "let-england-shake": "let-england-shake-pj-harvey",
  "let-it-bleed": "let-it-bleed-the-rolling-stones",
  "like-a-prayer": "like-a-prayer-madonna",
  "listen-without-prejudice-vol-1": "listen-without-prejudice-vol-1-george-michael",
  "live-at-the-apollo": "live-at-the-apollo-james-brown",
  "london-calling": "london-calling-the-clash",
  "love-deluxe": "love-deluxe-sade",
  "loveless": "loveless-my-bloody-valentine",
  "low": "low-david-bowie",
  "lust-for-life": "lust-for-life-iggy-pop",
  "marquee-moon": "marquee-moon-television",
  "master-of-puppets": "master-of-puppets-metallica",
  "meat-is-murder": "meat-is-murder-the-smiths",
  "melodrama": "melodrama-lorde",
  "mezzanine": "mezzanine-massive-attack",
  "music-for-the-masses": "music-for-the-masses-depeche-mode",
  "my-aim-is-true": "my-aim-is-true-elvis-costello",
  "my-life-in-the-bush-of-ghosts": "my-life-in-the-bush-of-ghosts-brian-eno-david-byrne",
  "my-life": "my-life-mary-j-blige",
  "never-mind-the-bollocks-heres-the-sex-pistols": "never-mind-the-bollocks-heres-the-sex-pistols-sex-pistols",
  "norman-fucking-rockwell": "norman-fucking-rockwell-lana-del-rey",
  "off-the-wall": "off-the-wall-michael-jackson",
  "ok-computer": "ok-computer-radiohead",
  "origin-of-symmetry": "origin-of-symmetry-muse",
  "paid-in-full": "paid-in-full-eric-b-rakim",
  "paranoid": "paranoid-black-sabbath",
  "parklife": "parklife-blur",
  "pauls-boutique": "pauls-boutique-beastie-boys",
  "pink-moon": "pink-moon-nick-drake",
  "psychocandy": "psychocandy-the-jesus-and-mary-chain",
  "pure-heroine": "pure-heroine-lorde",
  "purple-rain": "purple-rain-prince-and-the-revolution",
  "rage-against-the-machine": "rage-against-the-machine-rage-against-the-machine",
  "ramones": "ramones-ramones",
  "raw-power": "raw-power-iggy-and-the-stooges",
  "ready-to-die": "ready-to-die-the-notorious-b-i-g",
  "reasonable-doubt": "reasonable-doubt-jay-z",
  "remain-in-light": "remain-in-light-talking-heads",
  "renaissance": "renaissance-beyonce",
  "rubber-soul": "rubber-soul-the-beatles",
  "rumours": "rumours-fleetwood-mac",
  "screamadelica": "screamadelica-primal-scream",
  "sgt-peppers-lonely-hearts-club-band": "sgt-peppers-lonely-hearts-club-band-the-beatles",
  "sign-o-the-times": "sign-o-the-times-prince",
  "silent-alarm": "silent-alarm-bloc-party",
  "since-i-left-you": "since-i-left-you-the-avalanches",
  "slanted-and-enchanted": "slanted-and-enchanted-pavement",
  "sos": "sos-sza",
  "sound-of-silver": "sound-of-silver-lcd-soundsystem",
  "stankonia": "stankonia-outkast",
  "star-time": "star-time-james-brown",
  "station-to-station": "station-to-station-david-bowie",
  "straight-outta-compton": "straight-outta-compton-n-w-a",
  "super-fly": "super-fly-curtis-mayfield",
  "tago-mago": "tago-mago-can",
  "take-care": "take-care-drake",
  "talking-book": "talking-book-stevie-wonder",
  "tapestry": "tapestry-carole-king",
  "the-band": "the-band-the-band",
  "the-beatles-white-album": "the-beatles-white-album-the-beatles",
  "the-bends": "the-bends-radiohead",
  "the-blueprint": "the-blueprint-jay-z",
  "the-college-dropout": "the-college-dropout-kanye-west",
  "the-dark-side-of-the-moon": "the-dark-side-of-the-moon-pink-floyd",
  "the-doors": "the-doors-the-doors",
  "the-downward-spiral": "the-downward-spiral-nine-inch-nails",
  "the-fame-monster": "the-fame-monster-lady-gaga",
  "the-freewheelin-bob-dylan": "the-freewheelin-bob-dylan-bob-dylan",
  "the-great-twenty-eight": "the-great-twenty-eight-chuck-berry",
  "the-holy-bible": "the-holy-bible-manic-street-preachers",
  "the-joshua-tree": "the-joshua-tree-u2",
  "the-libertines": "the-libertines-the-libertines",
  "the-low-end-theory": "the-low-end-theory-a-tribe-called-quest",
  "the-marshall-mathers-lp": "the-marshall-mathers-lp-eminem",
  "the-miseducation-of-lauryn-hill": "the-miseducation-of-lauryn-hill-lauryn-hill",
  "the-modern-lovers": "the-modern-lovers-the-modern-lovers",
  "the-rise-and-fall-of-ziggy-stardust-and-the-spiders-from-mars": "the-rise-and-fall-of-ziggy-stardust-and-the-spiders-from-mars-david-bowie",
  "the-stone-roses": "the-stone-roses-the-stone-roses",
  "the-sun-sessions": "the-sun-sessions-elvis-presley",
  "the-velvet-underground-and-nico": "the-velvet-underground-nico-the-velvet-underground-and-nico",
  "the-wall": "the-wall-pink-floyd",
  "theres-a-riot-goin-on": "theres-a-riot-goin-on-sly-and-the-family-stone",
  "thriller": "thriller-michael-jackson",
  "to-pimp-a-butterfly": "to-pimp-a-butterfly-kendrick-lamar",
  "trans-europe-express": "trans-europe-express-kraftwerk",
  "turn-on-the-bright-lights": "turn-on-the-bright-lights-interpol",
  "un-verano-sin-ti": "un-verano-sin-ti-bad-bunny",
  "unknown-pleasures": "unknown-pleasures-joy-division",
  "untrue": "untrue-burial",
  "up-the-bracket": "up-the-bracket-the-libertines",
  "voodoo": "voodoo-d-angelo",
  "whatever-people-say-i-am-thats-what-im-not": "whatever-people-say-i-am-that-s-what-i-m-not-arctic-monkeys",
  "whats-the-story-morning-glory": "whats-the-story-morning-glory-oasis",
  "when-we-all-fall-asleep-where-do-we-go": "when-we-all-fall-asleep-where-do-we-go-billie-eilish",
  "whos-next": "whos-next-the-who",
  "are-you-experienced": "are-you-experienced-the-jimi-hendrix-experience",
  "beyonce": "beyonce-beyonce",
  "get-rich-or-die-tryin": "get-rich-or-die-tryin-50-cent",
  "my-beautiful-dark-twisted-fantasy": "my-beautiful-dark-twisted-fantasy-kanye-west",
  "supa-dupa-fly": "supa-dupa-fly-missy-elliott",
  "the-blueprint-2": "the-blueprint-2-jay-z",
  "the-chronic": "the-chronic-dr-dre",
  "at-san-quentin": "at-san-quentin-johnny-cash",
  "the-boatmans-call": "the-boatmans-call-nick-cave-and-the-bad-seeds",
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
 * Loads tracklist and personnel credits from /api/albums/<slug>/details, falling
 * back to the static track file for albums listed in TRACK_SLUGS. Caches results
 * in memory and localStorage, and remains safe if older array entries exist in cache.
 * @param {object} album
 * @returns {Promise<{ tracks: Array, personnel: { musicians: Array, production: Array } | null }>}
 */
export async function getAlbumDetails(album) {
  if (!album) return { tracks: [], personnel: null };

  if (Array.isArray(album.tracks) && album.tracks.length > 0) {
    return { tracks: album.tracks, personnel: album.personnel || null };
  }

  const resolvedSlug = resolveTrackSlug(album.slug);
  if (!resolvedSlug) return { tracks: [], personnel: null };

  const cacheKey = `${TRACK_CACHE_PREFIX}${resolvedSlug}`;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      // Saved before the album was last edited (e.g. personnel added): fetch it again.
      const stale = (parsed?.version || 0) !== (album.version || 0);
      if (parsed && Array.isArray(parsed.tracks) && !stale) {
        const personnel = parsed.personnel || null;
        album.tracks = parsed.tracks;
        album.personnel = personnel;
        return { tracks: parsed.tracks, personnel };
      }
      if (Array.isArray(parsed) && !album.version) {
        const personnel = album.personnel || null;
        album.tracks = parsed;
        return { tracks: parsed, personnel };
      }
    }
  } catch (_) {
    // Ignore storage read errors
  }

  try {
    // The catalogue API first (covers albums imported since the static files were frozen),
    // then the static track file for previews without the Worker.
    let res = await fetch(`/api/albums/${encodeURIComponent(resolvedSlug)}/details`, { headers: { Accept: "application/json" } }).catch(
      () => null
    );
    if (!res?.ok || !(res.headers.get("Content-Type") || "").includes("application/json")) {
      if (!TRACK_SLUGS.has(resolvedSlug)) return { tracks: [], personnel: null };
      res = await fetch(`./data/tracks/${resolvedSlug}.json`);
    }
    if (!res.ok) return { tracks: [], personnel: null };

    const payload = await res.json();
    const details = {
      tracks: Array.isArray(payload?.tracks) ? payload.tracks : [],
      personnel: payload?.personnel || null,
    };

    album.tracks = details.tracks;
    album.personnel = details.personnel;

    try {
      localStorage.setItem(cacheKey, JSON.stringify({ ...details, version: album.version || 0 }));
    } catch (_) {
      // Ignore quota errors
    }

    return details;
  } catch (_) {
    return { tracks: [], personnel: null };
  }
}