/**
 * @fileoverview "The best-sellers the lists forgot": the BSA Ranking's 100 best-selling albums
 * of all time (bestsellingalbums.org/overall, pages 1 and 2, last updated by the site on
 * 28 May 2025 and read on 30 December 2026), checked against the six source lists in
 * data/lists.json and the live consensus. Wikipedia's best-selling albums pages were used as
 * a cross-check (66 of their combined top 100 are on no list).
 */

// [BSA rank, album, artist, year, sales, lists it's on (of 6), album slug if on a list]
const ROWS = [
  [1, "Thriller", "Michael Jackson", 1982, "56.6m", 5, "thriller-michael-jackson"],
  [2, "Their Greatest Hits (1971–1975)", "Eagles", 1976, "41.2m", 0, null],
  [3, "Back in Black", "AC/DC", 1980, "32.5m", 3, "back-in-black-ac-dc"],
  [4, "The Dark Side of the Moon", "Pink Floyd", 1973, "32.5m", 5, "the-dark-side-of-the-moon-pink-floyd"],
  [5, "Hotel California", "Eagles", 1976, "32.4m", 2, "hotel-california-eagles"],
  [6, "Rumours", "Fleetwood Mac", 1977, "31.7m", 5, "rumours-fleetwood-mac"],
  [7, "Come On Over", "Shania Twain", 1997, "31.3m", 1, "come-on-over-shania-twain"],
  [8, "The Bodyguard", "Whitney Houston", 1992, "31.2m", 0, null],
  [9, "Led Zeppelin IV", "Led Zeppelin", 1971, "30.8m", 4, "led-zeppelin-iv-led-zeppelin"],
  [10, "Jagged Little Pill", "Alanis Morissette", 1995, "28.7m", 3, "jagged-little-pill-alanis-morissette"],
  [11, "21", "Adele", 2011, "28.2m", 4, "21-adele"],
  [12, "Legend", "Bob Marley & the Wailers", 1984, "26.5m", 0, null],
  [13, "Metallica", "Metallica", 1991, "26.1m", 0, null],
  [14, "Let's Talk About Love", "Celine Dion", 1997, "25.5m", 0, null],
  [15, "Gold: Greatest Hits", "ABBA", 1992, "25.4m", 0, null],
  [16, "1", "The Beatles", 2000, "25.2m", 0, null],
  [17, "Grease", "Soundtrack", 1978, "24.6m", 0, null],
  [18, "Dirty Dancing", "Soundtrack", 1987, "24.5m", 0, null],
  [19, "Appetite for Destruction", "Guns N' Roses", 1987, "24.4m", 4, "appetite-for-destruction-guns-n-roses"],
  [20, "Dookie", "Green Day", 1994, "24.3m", 0, null],
  [21, "Falling into You", "Celine Dion", 1996, "23.4m", 1, "falling-into-you-celine-dion"],
  [22, "Supernatural", "Santana", 1999, "23.4m", 0, null],
  [23, "Cracked Rear View", "Hootie & the Blowfish", 1994, "23.3m", 0, null],
  [24, "Saturday Night Fever", "Bee Gees and others", 1977, "22.9m", 0, null],
  [25, "Born in the U.S.A.", "Bruce Springsteen", 1984, "22.7m", 0, null],
  [26, "Bat Out of Hell", "Meat Loaf", 1977, "22.5m", 1, "bat-out-of-hell-meat-loaf"],
  [27, "Greatest Hits", "Queen", 1981, "22.5m", 0, null],
  [28, "Nevermind", "Nirvana", 1991, "22.0m", 4, "nevermind-nirvana"],
  [29, "Bad", "Michael Jackson", 1987, "21.9m", 0, null],
  [30, "Come Away with Me", "Norah Jones", 2002, "21.9m", 0, null],
  [31, "...Baby One More Time", "Britney Spears", 1999, "21.2m", 0, null],
  [32, "The Immaculate Collection", "Madonna", 1990, "20.7m", 0, null],
  [33, "Titanic", "Soundtrack", 1997, "20.4m", 0, null],
  [34, "The Eminem Show", "Eminem", 2002, "20.2m", 0, null],
  [35, "25", "Adele", 2015, "20.0m", 0, null],
  [36, "Millennium", "Backstreet Boys", 1999, "19.7m", 0, null],
  [37, "Brothers in Arms", "Dire Straits", 1985, "19.6m", 1, "brothers-in-arms-dire-straits"],
  [38, "Sgt. Pepper's Lonely Hearts Club Band", "The Beatles", 1967, "19.1m", 4, "sgt-peppers-lonely-hearts-club-band-the-beatles"],
  [39, "Dangerous", "Michael Jackson", 1991, "19.1m", 0, null],
  [40, "Music Box", "Mariah Carey", 1993, "19.0m", 0, null],
  [41, "The Marshall Mathers LP", "Eminem", 2000, "18.9m", 1, "the-marshall-mathers-lp-eminem"],
  [42, "The Wall", "Pink Floyd", 1979, "18.8m", 1, "the-wall-pink-floyd"],
  [43, "No Fences", "Garth Brooks", 1990, "18.8m", 0, null],
  [44, "Greatest Hits", "Elton John", 1974, "18.6m", 0, null],
  [45, "Greatest Hits", "Journey", 1988, "18.6m", 0, null],
  [46, "Slippery When Wet", "Bon Jovi", 1986, "18.6m", 1, "slippery-when-wet-bon-jovi"],
  [47, "Spice", "Spice Girls", 1996, "18.6m", 0, null],
  [48, "Whitney Houston", "Whitney Houston", 1985, "18.4m", 1, "whitney-houston-whitney-houston"],
  [49, "Cross Road", "Bon Jovi", 1994, "18.3m", 0, null],
  [50, "Simon and Garfunkel's Greatest Hits", "Simon & Garfunkel", 1972, "18.2m", 0, null],
  [51, "Boston", "Boston", 1976, "18.2m", 0, null],
  [52, "No Jacket Required", "Phil Collins", 1985, "18.1m", 0, null],
  [53, "Abbey Road", "The Beatles", 1969, "18.0m", 4, "abbey-road-the-beatles"],
  [54, "Hybrid Theory", "Linkin Park", 2000, "17.8m", 0, null],
  [55, "The Joshua Tree", "U2", 1987, "17.8m", 3, "the-joshua-tree-u2"],
  [56, "Unplugged", "Eric Clapton", 1992, "17.7m", 0, null],
  [57, "Confessions", "Usher", 2004, "17.5m", 1, "confessions-usher"],
  [58, "Daydream", "Mariah Carey", 1995, "17.3m", 0, null],
  [59, "Elvis' Christmas Album", "Elvis Presley", 1957, "17.2m", 0, null],
  [60, "Oops!... I Did It Again", "Britney Spears", 2000, "16.6m", 0, null],
  [61, "Curtain Call: The Hits", "Eminem", 2005, "16.3m", 0, null],
  [62, "All the Way... A Decade of Song", "Celine Dion", 1999, "16.2m", 0, null],
  [63, "Greatest Hits 1974–78", "Steve Miller Band", 1978, "16.0m", 0, null],
  [64, "Greatest Hits II", "Queen", 1991, "16.0m", 0, null],
  [65, "Happy Nation / The Sign", "Ace of Base", 1993, "16.0m", 0, null],
  [66, "Purple Rain", "Prince and the Revolution", 1984, "15.9m", 5, "purple-rain-prince-and-the-revolution"],
  [67, "Ten", "Pearl Jam", 1991, "15.7m", 0, null],
  [68, "Whitney", "Whitney Houston", 1987, "15.4m", 0, null],
  [69, "Led Zeppelin II", "Led Zeppelin", 1969, "15.4m", 3, "led-zeppelin-ii-led-zeppelin"],
  [70, "Fallen", "Evanescence", 2003, "15.4m", 0, null],
  [71, "Tapestry", "Carole King", 1971, "15.4m", 4, "tapestry-carole-king"],
  [72, "Californication", "Red Hot Chili Peppers", 1999, "15.1m", 0, null],
  [73, "1989", "Taylor Swift", 2014, "15.0m", 3, "1989-taylors-version-taylor-swift"],
  [74, "Like a Virgin", "Madonna", 1984, "15.0m", 0, null],
  [75, "Aashiqui", "Soundtrack", 1990, "15.0m", 0, null],
  [76, "1967–1970", "The Beatles", 1973, "14.7m", 0, null],
  [77, "Tracy Chapman", "Tracy Chapman", 1988, "14.6m", 0, null],
  [78, "Ropin' the Wind", "Garth Brooks", 1991, "14.6m", 0, null],
  [79, "The Lion King", "Soundtrack", 1994, "14.5m", 0, null],
  [80, "The Woman in Me", "Shania Twain", 1995, "14.5m", 0, null],
  [81, "CrazySexyCool", "TLC", 1994, "14.4m", 0, null],
  [82, "Faith", "George Michael", 1987, "14.4m", 1, "faith-george-michael"],
  [83, "The Fame", "Lady Gaga", 2008, "14.3m", 0, null],
  [84, "True Blue", "Madonna", 1986, "14.2m", 1, "true-blue-madonna"],
  [85, "Hysteria", "Def Leppard", 1987, "14.2m", 0, null],
  [86, "No Need to Argue", "The Cranberries", 1994, "14.1m", 0, null],
  [87, "÷ (Divide)", "Ed Sheeran", 2017, "14.1m", 0, null],
  [88, "The Beatles (White Album)", "The Beatles", 1968, "14.1m", 3, "the-beatles-white-album-the-beatles"],
  [89, "Eliminator", "ZZ Top", 1983, "14.0m", 0, null],
  [90, "The Sound of Music", "Soundtrack", 1965, "14.0m", 0, null],
  [91, "Backstreet Boys", "Backstreet Boys", 1996, "14.0m", 0, null],
  [92, "II", "Boyz II Men", 1994, "14.0m", 0, null],
  [93, "...But Seriously", "Phil Collins", 1989, "14.0m", 0, null],
  [94, "The Miseducation of Lauryn Hill", "Lauryn Hill", 1998, "13.9m", 5, "the-miseducation-of-lauryn-hill-lauryn-hill"],
  [95, "The Score", "Fugees", 1996, "13.8m", 0, null],
  [96, "Can't Slow Down", "Lionel Richie", 1983, "13.8m", 1, "cant-slow-down-lionel-richie"],
  [97, "Wide Open Spaces", "Dixie Chicks", 1998, "13.7m", 0, null],
  [98, "Greatest Hits Volume I & Volume II", "Billy Joel", 1985, "13.6m", 0, null],
  [99, "Yourself or Someone Like You", "Matchbox Twenty", 1996, "13.6m", 0, null],
  [100, "Tragic Kingdom", "No Doubt", 1995, "13.6m", 0, null],
];

const table = () =>
  `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="border-b border-zinc-800 text-left text-[11px] uppercase tracking-wider text-zinc-500"><th class="py-2 pr-3 font-semibold">#</th><th class="py-2 pr-3 font-semibold">Album</th><th class="py-2 pr-3 font-semibold">Year</th><th class="py-2 pr-3 font-semibold">Sales</th><th class="py-2 font-semibold">Lists</th></tr></thead>
    <tbody>${ROWS.map(
      ([rank, album, artist, year, sales, lists, slug]) =>
        `<tr class="border-b border-zinc-800/60 last:border-0"><td class="py-2 pr-3 font-mono text-zinc-500">${rank}</td><td class="py-2 pr-3">${slug ? `<a href="/album/${slug}">${album}</a>` : `<em>${album}</em>`} <span class="text-zinc-400">&middot; ${artist}</span></td><td class="py-2 pr-3 font-mono">${year}</td><td class="py-2 pr-3 font-mono">${sales}</td><td class="py-2 font-mono">${lists ? `${lists} of 6` : `<strong>none</strong>`}</td></tr>`
    ).join("")}</tbody>
  </table></div>`;

export default {
  slug: "best-selling-albums-missing-from-the-lists",
  title: "The 69 Best-Sellers the Greatest-Albums Lists Forgot",
  description:
    "69 of the world's 100 best-selling albums are on none of six major greatest-albums lists, from The Bodyguard to Bad and Metallica's Black Album.",
  published: "2026-12-30",
  image: "thriller-michael-jackson",
  body: `
<p>Sales and greatness are different measures, but you might expect them to overlap more than they do. We took the world's 100 best-selling albums, as ranked by <a href="https://bestsellingalbums.org/overall/">BestSellingAlbums.org</a>, and checked each one against the six "greatest albums" lists that Bordawax combines: <a href="/list/apple-music">Apple Music</a>, <a href="/list/rolling-stone">Rolling Stone</a>, <a href="/list/consequence">Consequence</a>, <a href="/list/nme">NME</a>, <a href="/list/bbc-radio-2">BBC Radio 2</a> and <a href="/list/pitchfork-readers">Pitchfork readers</a>.</p>

<h2>More than two-thirds of the best-sellers are on no list at all</h2>
<p><strong>69 of the 100 best-selling albums appear on none of the six lists.</strong> Between them those 69 albums have sold about 1.28 billion copies, nearly twice as many as the 31 that did make a list (about 0.7 billion).</p>
<ul>
  <li>Two of the ten biggest sellers are missing: the Eagles' <em>Their Greatest Hits (1971–1975)</em>, the second best-selling album of all time with 41.2 million, and <em>The Bodyguard</em> (31.2 million).</li>
  <li>14 of the top 25 and 31 of the top 50 are missing.</li>
  <li>Only 16 of the best-selling 100 make the <a href="/list/consensus">Bordawax consensus Top 100</a>, led by <a href="/album/thriller-michael-jackson">Thriller</a> at #5.</li>
  <li>No best-seller is on all six lists. Five come closest, on five each: <a href="/album/thriller-michael-jackson">Thriller</a>, <a href="/album/the-dark-side-of-the-moon-pink-floyd">The Dark Side of the Moon</a>, <a href="/album/rumours-fleetwood-mac">Rumours</a>, <a href="/album/purple-rain-prince-and-the-revolution">Purple Rain</a> and <a href="/album/the-miseducation-of-lauryn-hill-lauryn-hill">The Miseducation of Lauryn Hill</a>.</li>
</ul>

<h2>Compilations and soundtracks never stood a chance</h2>
<p>Some of the gap has a simple explanation: greatest-albums lists rank albums as works, not as products. Not one compilation, live album or Christmas album in the best-selling 100 makes any of the six lists, and the only soundtrack that does is <a href="/album/purple-rain-prince-and-the-revolution">Purple Rain</a>, which is really a Prince album. That accounts for 26 of the 69:</p>
<ul>
  <li><strong>16 compilations</strong>, including the Eagles' <em>Their Greatest Hits</em>, Bob Marley's <em>Legend</em>, ABBA's <em>Gold</em>, The Beatles' <em>1</em>, Queen's first two <em>Greatest Hits</em> and Madonna's <em>The Immaculate Collection</em>.</li>
  <li><strong>8 soundtracks</strong>: <em>The Bodyguard</em>, <em>Grease</em>, <em>Dirty Dancing</em>, <em>Saturday Night Fever</em>, <em>Titanic</em>, <em>The Lion King</em>, <em>The Sound of Music</em> and the Bollywood hit <em>Aashiqui</em>.</li>
  <li><strong>1 live album</strong>, Eric Clapton's <em>Unplugged</em>, and <strong>1 Christmas album</strong>, Elvis Presley's.</li>
</ul>
<p>The other 43 are ordinary studio albums, and they're where the real disagreement lies.</p>

<h2>The studio albums the critics passed over</h2>
<p>Some famous names miss out not because the lists ignore the artist, but because they choose a different album. Michael Jackson has <a href="/album/thriller-michael-jackson">Thriller</a> on five lists, yet <em>Bad</em> (21.9 million) and <em>Dangerous</em> (19.1 million) appear on none. Lady Gaga's <em>The Fame</em> misses out, though its reissue, <a href="/album/the-fame-monster-lady-gaga">The Fame Monster</a>, is on Apple Music's list at #89.</p>
<p>Others are blockbusters the lists leave out entirely:</p>
<ul>
  <li><strong>Metallica's</strong> self-titled "Black Album" (26.1 million) and <strong>Celine Dion's</strong> <em>Let's Talk About Love</em> (25.5 million), the two biggest-selling studio albums on no list.</li>
  <li><strong>Green Day's</strong> <em>Dookie</em>, <strong>Santana's</strong> <em>Supernatural</em>, <strong>Hootie &amp; the Blowfish's</strong> <em>Cracked Rear View</em> and <strong>Bruce Springsteen's</strong> <em>Born in the U.S.A.</em>, all with more than 22 million sales.</li>
  <li><strong>Norah Jones's</strong> <em>Come Away with Me</em> and <strong>Eminem's</strong> <em>The Eminem Show</em>, the two best-selling studio albums of the 2000s on no list.</li>
  <li>Pearl Jam's <em>Ten</em> and the Red Hot Chili Peppers' <em>Californication</em>, rock albums with critical reputations, also miss every list.</li>
</ul>

<h2>The 1990s is where the lists and the charts part ways</h2>
<p>The best-selling 100 includes 40 albums from the 1990s, more than from any other decade, and <strong>35 of them are on none of the six lists</strong>. That was the CD boom: country crossovers from Garth Brooks and Shania Twain, boy bands, Mariah Carey and Ace of Base sold in huge numbers that critics have never matched with praise. Only <a href="/album/jagged-little-pill-alanis-morissette">Jagged Little Pill</a>, <a href="/album/nevermind-nirvana">Nevermind</a>, <a href="/album/the-miseducation-of-lauryn-hill-lauryn-hill">The Miseducation of Lauryn Hill</a>, <a href="/album/come-on-over-shania-twain">Come On Over</a> and <a href="/album/falling-into-you-celine-dion">Falling into You</a> made a list.</p>
<p>The fan-voted list doesn't close the gap either. 29 of the best-selling 100 were released between 1996 and 2021, the years the Pitchfork readers' poll covers, but only one made that list: <a href="/album/the-miseducation-of-lauryn-hill-lauryn-hill">The Miseducation of Lauryn Hill</a>. BBC Radio 2's list, voted on by its listeners, is the closest to the charts, with 20 best-sellers, ahead of Apple Music, Consequence and Rolling Stone (18 each) and NME (10).</p>

<h2>The full list</h2>
<p>The world's 100 best-selling albums, with how many of the six lists include each one. Albums on at least one list link to their Bordawax page.</p>
${table()}

<h2>How we built it</h2>
<p>The sales ranking is the <a href="https://bestsellingalbums.org/overall/">BSA Ranking of the best-selling albums of all time</a>, last updated by BestSellingAlbums.org on 28 May 2025 and read on 30 December 2026. Its figures are built from certifications and include downloads and streams converted into album sales, so they're lower than the claimed figures often quoted: <em>Thriller</em> is at 56.6 million here, against claims of 70 million. We matched each album to the six lists by hand where titles differ, for example treating Whitney Houston's <em>Whitney</em> (1987) as a different album from her debut <em>Whitney Houston</em>, which is on BBC Radio 2's list.</p>
<p>As a cross-check, we also combined Wikipedia's <a href="https://en.wikipedia.org/wiki/List_of_best-selling_albums">List of best-selling albums</a> and <a href="https://en.wikipedia.org/wiki/List_of_best-selling_albums_of_the_21st_century">List of best-selling albums of the 21st century</a> into a top 100 of claimed sales. It shares 75 albums with the BSA top 100 and gives much the same answer: 66 of its 100 are on none of the six lists.</p>
`,
};
