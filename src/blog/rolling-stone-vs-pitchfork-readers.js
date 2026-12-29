/**
 * @fileoverview "Critics vs. fans": Rolling Stone's 2023 top 100 against the Pitchfork
 * readers' 25th-anniversary poll. Figures were taken from data/lists.json and the live
 * catalogue on 29 December 2026.
 */

const table = (rows) =>
  `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="border-b border-zinc-800 text-left text-[11px] uppercase tracking-wider text-zinc-500"><th class="py-2 pr-3 font-semibold">Album</th><th class="py-2 pr-3 font-semibold">Rolling Stone</th><th class="py-2 font-semibold">Pitchfork readers</th></tr></thead>
    <tbody>${rows
      .map(
        ([album, href, rs, pf]) =>
          `<tr class="border-b border-zinc-800/60 last:border-0"><td class="py-2 pr-3"><a href="${href}">${album}</a></td><td class="py-2 pr-3 font-mono">${rs}</td><td class="py-2 font-mono">${pf}</td></tr>`
      )
      .join("")}</tbody>
  </table></div>`;

export default {
  slug: "rolling-stone-vs-pitchfork-readers",
  title: "Critics vs. Fans: What Rolling Stone and Pitchfork Readers Disagree On",
  description:
    "Rolling Stone's all-time list and Pitchfork readers' favourite albums of 1996–2021 share only 15 albums. Here's where critics and fans split, and why.",
  published: "2026-12-29",
  image: "kid-a-radiohead",
  // The chart, as the preview image for links shared on Reddit and social sites.
  imagePath: "/assets/blog/rs-vs-pitchfork-readers.png",
  body: `
<p>Rolling Stone's all-time list and Pitchfork readers' favourite albums measure different things. One is a magazine ranking all of recorded music; the other is a fan vote on the albums of 1996 to 2021, taken for Pitchfork's 25th anniversary. Put side by side, they still show clearly where critics and fans part ways.</p>
<p>Bordawax combines six "greatest albums" lists into one consensus ranking, including <a href="/list/rolling-stone">Rolling Stone's 2023 top 100</a> and the top 100 of <a href="/list/pitchfork-readers">the Pitchfork readers' poll</a>. Here's what comparing the two shows.</p>

<h2>They agree on only 15 albums</h2>
<p>Only <strong>15 albums appear on both lists</strong>. That's less of a split than it sounds: just 20 albums in Rolling Stone's top 100 come from 1996–2021 at all, the years the Pitchfork poll covers, and <strong>15 of those 20 are on the fans' list too</strong>. Within that window, critics and fans mostly agree on <em>which</em> albums matter. They disagree about <em>how much</em>.</p>

<figure class="my-2">
  <a href="/assets/blog/rs-vs-pitchfork-readers.png"><img src="/assets/blog/rs-vs-pitchfork-readers.svg" width="1200" height="1262" alt="Scatter chart of the 15 albums on both lists, Rolling Stone rank against Pitchfork readers' rank. Points above the diagonal, such as Kid A, OK Computer, Blonde and good kid, m.A.A.d city, rank higher with the fans; points below it, such as The Miseducation of Lauryn Hill and Voodoo, rank higher with Rolling Stone." class="h-auto w-full rounded-xl border border-zinc-800" loading="lazy" /></a>
  <figcaption class="mt-2 text-xs text-zinc-500">Each dot is an album on both lists. Above the dashed line the fans rank it higher; below it, Rolling Stone does. Labels show Rolling Stone rank / Pitchfork readers' rank.</figcaption>
</figure>

<h2>The biggest gaps in ranking</h2>
${table([
  ["<em>Kid A</em>, Radiohead (2000)", "/album/kid-a-radiohead", "#20", "<strong>#1</strong>"],
  ["<em>OK Computer</em>, Radiohead (1997)", "/album/ok-computer-radiohead", "#42", "<strong>#2</strong>"],
  ["<em>Blonde</em>, Frank Ocean (2016)", "/album/blonde-frank-ocean", "#79", "<strong>#6</strong>"],
  ["<em>good kid, m.A.A.d city</em>, Kendrick Lamar (2012)", "/album/good-kid-m-a-a-d-city-kendrick-lamar", "#93", "<strong>#9</strong>"],
  ["<em>The Miseducation of Lauryn Hill</em> (1998)", "/album/the-miseducation-of-lauryn-hill-lauryn-hill", "<strong>#10</strong>", "#50"],
  ["<em>Voodoo</em>, D'Angelo (2000)", "/album/voodoo-d-angelo", "<strong>#28</strong>", "#86"],
])}
<p>The fans push Radiohead, Frank Ocean and Kendrick Lamar to the top. Rolling Stone ranks the soul and R&amp;B records higher: <em>Miseducation</em> is in its top 10 but only #50 with the fans, and <em>Voodoo</em> is #28 against #86.</p>

<h2>What the fans have that Rolling Stone doesn't</h2>
<p>These albums from Pitchfork readers' top 20 aren't on Rolling Stone's list at all:</p>
<ul>
  <li><a href="/album/in-rainbows-radiohead"><em>In Rainbows</em></a>, Radiohead (fans' #4)</li>
  <li><a href="/album/funeral-arcade-fire"><em>Funeral</em></a>, Arcade Fire (#7)</li>
  <li><a href="/album/is-this-it-the-strokes"><em>Is This It</em></a>, The Strokes (#8)</li>
  <li><a href="/album/yankee-hotel-foxtrot-wilco"><em>Yankee Hotel Foxtrot</em></a>, Wilco (#10)</li>
  <li><a href="/album/in-the-aeroplane-over-the-sea-neutral-milk-hotel"><em>In the Aeroplane Over the Sea</em></a>, Neutral Milk Hotel (#11)</li>
  <li><a href="/album/illinois-sufjan-stevens"><em>Illinois</em></a>, Sufjan Stevens (#12)</li>
  <li><a href="/album/yeezus-kanye-west"><em>Yeezus</em></a>, Kanye West (#13)</li>
  <li><a href="/album/channel-orange-frank-ocean"><em>Channel Orange</em></a>, Frank Ocean (#14)</li>
  <li><a href="/album/sound-of-silver-lcd-soundsystem"><em>Sound of Silver</em></a>, LCD Soundsystem (#15)</li>
  <li><a href="/album/madvillainy-madvillain"><em>Madvillainy</em></a>, Madvillain (#16)</li>
</ul>
<p>It's essentially the 2000s indie canon, and the genre tallies say the same. On the fans' list, alternative is the biggest group by far (37 albums), followed by electronic (17) and hip-hop (15). Rolling Stone's 20 albums from the same years are mostly hip-hop (8) and R&amp;B/soul (6), with only 2 alternative records.</p>

<h2>What Rolling Stone has that the fans skipped</h2>
<p>Five of Rolling Stone's 1996–2021 picks aren't in the fans' top 100:</p>
<ul>
  <li><a href="/album/the-blueprint-jay-z"><em>The Blueprint</em></a> and <a href="/album/reasonable-doubt-jay-z"><em>Reasonable Doubt</em></a>, Jay-Z</li>
  <li><a href="/album/beyonce-beyonce"><em>Beyoncé</em></a>, Beyoncé</li>
  <li><a href="/album/21-adele"><em>21</em></a>, Adele</li>
  <li><a href="/album/when-we-all-fall-asleep-where-do-we-go-billie-eilish"><em>When We All Fall Asleep, Where Do We Go?</em></a>, Billie Eilish</li>
</ul>
<p>They're big, mainstream records, roughly the kind a Pitchfork readers' poll overlooks.</p>

<h2>The artists each list loves</h2>
<ul>
  <li><strong>Pitchfork readers:</strong> <a href="/artist/radiohead">Radiohead</a> and <a href="/artist/kanye-west">Kanye West</a>, 5 albums each, then Kendrick Lamar, Fiona Apple and Bon Iver with 3 each.</li>
  <li><strong>Rolling Stone:</strong> <a href="/artist/the-beatles">The Beatles</a> (5), <a href="/artist/bob-dylan">Bob Dylan</a> (4), then Stevie Wonder, the Rolling Stones and Beyoncé with 3 each.</li>
</ul>
<p>Beyoncé is the only artist from the last 30 years among Rolling Stone's most-listed.</p>

<h2>So who's right?</h2>
<p>Neither, which is why Bordawax combines them. In the <a href="/list/consensus">Consensus Top 100</a>, an album climbs by placing high on several lists, so <a href="/album/kid-a-radiohead"><em>Kid A</em></a> (#3 overall when this was written) beats albums only one camp loves. Look at <a href="/best/2000s">the best albums of the 2000s</a> across all six lists, or open <a href="/">the archive</a> and use the weight sliders to count critics or fans more.</p>
<p>Which side are you on: should <em>Kid A</em> be top 20, or #1?</p>
`,
};
