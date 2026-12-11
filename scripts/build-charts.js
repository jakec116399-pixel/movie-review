#!/usr/bin/env node
// Builds the "best albums by year" chart data from a MusicBrainz release-group
// JSON dump (one JSON object per line), read from a file or from stdin.
//
//   node scripts/build-charts.js [path/to/release-group] [--dump NAME]
//
// Writes:
//   data/charts/timeline.json   #1 album for every year, overall and per genre
//   data/charts/years/YYYY.json top 10 (top 20 for listening-ranked years) per year
//
// Two ranking methods:
//
// 1. "listening" (years in LISTEN_YEARS, currently the 1960s): every studio
//    album is scored by how many people play it on ListenBrainz, plus a bonus
//    for replays, nudged up or down by critic scores (Wikidata) or MusicBrainz
//    ratings where they exist. Listening data covers ~75% of albums, ratings
//    only a few percent, so listening leads and ratings adjust.
//
// 2. "community" (all other years, for now): MusicBrainz community ratings
//    (0–5 stars). Ratings are sparse
// (the typical rated album has 4 votes), so albums need MIN_VOTES votes and at
// least one genre or tag, and are ranked by a weighted score that pulls albums
// with few votes toward the average (a "Bayesian average").
// The genre requirement matters: in the Dec 2026 data, dozens of untagged
// albums were rated a perfect 5 by the same small group of accounts, which
// pushed real acclaim (Nevermind, OK Computer…) out of the top spot.

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const FIRST_YEAR = 1950;
const LAST_YEAR = new Date().getFullYear();
const MIN_VOTES = 6;
const PRIOR_VOTES = 25; // how many "average" votes every album starts with
const TOP_N = 10;

// Years ranked by the listening method, e.g. "1960-1969". Widen once happy.
const [LISTEN_FROM, LISTEN_TO] = (process.env.LISTEN_YEARS || "1960-1969").split("-").map(Number);
const isListenYear = y => y >= LISTEN_FROM && y <= LISTEN_TO;
const LISTEN_TOP_N = 20;
const MIN_LISTENERS = 10;
const UA = "listenography-charts/0.2 (personal music site; GitHub Actions)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isChristmas = (title, genres) => /\bchristmas\b|\bxmas\b/i.test(title) || genres.some(g => /christmas|holiday/.test(g));

// Broad genres offered in the dropdown. An album counts as a genre if one of
// its MusicBrainz genres is that name or contains it as a word
// ("indie rock" counts as rock, "synth-pop" as pop).
const GENRES = [
  "rock", "pop", "hip hop", "electronic", "jazz", "metal", "punk", "folk",
  "country", "r&b", "soul", "funk", "blues", "reggae", "classical", "ambient",
  "indie", "alternative", "experimental", "house", "techno", "latin", "singer-songwriter",
];

const args = process.argv.slice(2);
const dumpIdx = args.indexOf("--dump");
const dumpName = dumpIdx >= 0 ? args.splice(dumpIdx, 2)[1] : null;
const inputPath = args[0];
const outDir = path.join(__dirname, "..", "data", "charts");

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const genreTests = GENRES.map(g => [g, new RegExp(`(^|[^a-z&])${escapeRe(g)}($|[^a-z&])`)]);

function genresOf(rg) {
  // Prefer official genres; fall back to free-form tags.
  const list = (rg.genres && rg.genres.length ? rg.genres : rg.tags || [])
    .filter(x => x && x.name && (x.count ?? 1) > 0)
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .slice(0, 6)
    .map(x => x.name.toLowerCase());
  return list;
}

const candidates = []; // { year, score, album } for community-ranked years
const listenAlbums = new Map(); // id -> { year, album } for listening-ranked years
let lines = 0, kept = 0, bad = 0;

function consider(rg) {
  if (rg["primary-type"] !== "Album") return;
  if ((rg["secondary-types"] || []).length) return; // skip live, compilations, soundtracks…
  const date = rg["first-release-date"] || "";
  const year = Number(date.slice(0, 4));
  if (!(year >= FIRST_YEAR && year <= LAST_YEAR)) return;
  const rating = rg.rating || {};
  const votes = rating["votes-count"] || 0;
  const credit = rg["artist-credit"] || [];
  const genres = genresOf(rg);

  if (isListenYear(year)) {
    // Keep every studio album; listening data decides later.
    if (isChristmas(rg.title || "", genres)) return;
    listenAlbums.set(rg.id, {
      year,
      album: {
        id: rg.id,
        title: rg.title,
        artist: credit.map(c => (c.name || c.artist?.name || "") + (c.joinphrase || "")).join("") || "Unknown artist",
        artistId: credit[0]?.artist?.id || null,
        date,
        method: "listening",
        genres: genres.slice(0, 3),
        broad: GENRES.filter((g, i) => genres.some(name => genreTests[i][1].test(name))),
        rating: rating.value != null ? Math.round(Number(rating.value) * 100) / 100 : null,
        votes,
        listeners: null,
        plays: null,
        critics: null,   // average critic score out of 10
        criticCount: 0,
      },
    });
    kept++;
    return;
  }

  if (rating.value == null || votes < MIN_VOTES) return;
  if (!genres.length) return; // nobody tagged it: usually a sign of drive-by ratings
  candidates.push({
    year,
    value: Number(rating.value),
    votes,
    album: {
      id: rg.id,
      title: rg.title,
      artist: credit.map(c => (c.name || c.artist?.name || "") + (c.joinphrase || "")).join("") || "Unknown artist",
      artistId: credit[0]?.artist?.id || null,
      date,
      rating: Math.round(Number(rating.value) * 100) / 100,
      votes,
      method: "community",
      genres: genres.slice(0, 3),
      broad: GENRES.filter((g, i) => genres.some(name => genreTests[i][1].test(name))),
    },
  });
  kept++;
}


// ---------- Listening method: ListenBrainz + Wikidata ----------

async function postJson(url, body, headers, label) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { method: "POST", headers: { "User-Agent": UA, ...headers }, body });
    if (res.ok) return { res, data: await res.json() };
    if (res.status !== 429 && res.status < 500) throw new Error(`${label} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const wait = Number(res.headers.get("Retry-After")) || Number(res.headers.get("X-RateLimit-Reset-In")) || 5 * (attempt + 1);
    await sleep(wait * 1000);
  }
  throw new Error(`${label} kept refusing requests`);
}

async function addListeners() {
  const ids = [...listenAlbums.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const { res, data } = await postJson("https://api.listenbrainz.org/1/popularity/release-group",
      JSON.stringify({ release_group_mbids: ids.slice(i, i + 100) }), { "Content-Type": "application/json" }, "ListenBrainz");
    for (const row of Array.isArray(data) ? data : []) {
      const entry = listenAlbums.get(row.release_group_mbid);
      if (!entry) continue;
      entry.album.listeners = row.total_user_count ?? null;
      entry.album.plays = row.total_listen_count ?? null;
    }
    const left = Number(res.headers.get("X-RateLimit-Remaining"));
    await sleep(left === 0 ? (Number(res.headers.get("X-RateLimit-Reset-In")) || 5) * 1000 : 300);
    if ((i / 100) % 50 === 0) console.error(`…ListenBrainz: ${Math.min(i + 100, ids.length)} of ${ids.length} albums`);
  }
}

const GRADES = { "A+": 10, A: 9.3, "A-": 8.7, "B+": 8.3, B: 7.7, "B-": 7.3, "C+": 6.7, C: 6.3, "C-": 5.7, "D+": 5.3, D: 4.7, "D-": 4.3, E: 2, F: 2 };
// Wikidata often stores a bare number ("4.5", "96"); the scale depends on the reviewer.
const SCALES = [
  [/penguin guide to jazz/, 4],
  [/metacritic|anydecentmusic|album of the year/, 100],
  [/pitchfork|nme|popmatters|exclaim|drowned in sound|line of best fit|clash|spin|uncut|the skinny|resident advisor|ultimate guitar/, 10],
  [/allmusic|rolling stone|musichound|encyclopedia of popular music|guardian|mojo|^q$|q magazine|telegraph|independent|sputnikmusic|down ?beat|record collector|slant|musicomh|tiny mix tapes|the times|evening standard|virgin encyclopedia|jazz|great rock discography|kerrang|record mirror|blender|the observer|financial times|irish times|consequence/, 5],
];

function parseScore(raw, by = "") {
  const s = String(raw).trim().replace(/\s+/g, "").replace(",", ".");
  let m = s.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
  if (m && Number(m[2]) > 0) return Math.min(10, (Number(m[1]) / Number(m[2])) * 10);
  if (/^[★☆½]+$/.test(s)) {
    const full = (s.match(/★/g) || []).length, half = s.includes("½") ? 0.5 : 0;
    const total = full + half + (s.match(/☆/g) || []).length;
    return ((full + half) / (total >= 5 ? total : 5)) * 10;
  }
  if (GRADES[s.toUpperCase()] != null) return GRADES[s.toUpperCase()];
  m = s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) {
    const n = Number(m[1]);
    const known = SCALES.find(([re]) => re.test(by.toLowerCase()));
    const scale = known ? known[1] : n <= 5 ? 5 : n <= 10 ? 10 : 100;
    if (n <= scale) return (n / scale) * 10;
  }
  return null;
}

async function addCritics() {
  const ids = [...listenAlbums.keys()];
  const scores = new Map(); // id -> [{ by, raw, score }]
  for (let i = 0; i < ids.length; i += 200) {
    const query = `SELECT ?rgid ?score ?byLabel WHERE {
      VALUES ?rgid { ${ids.slice(i, i + 200).map(id => `"${id}"`).join(" ")} }
      ?item wdt:P436 ?rgid . ?item p:P444 ?st . ?st ps:P444 ?score .
      OPTIONAL { ?st pq:P447 ?by . }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
    const { data } = await postJson("https://query.wikidata.org/sparql", new URLSearchParams({ query }),
      { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/sparql-results+json" }, "Wikidata");
    for (const b of data.results.bindings) {
      const by = b.byLabel?.value || "";
      const score = parseScore(b.score.value, by);
      if (score == null) continue;
      const list = scores.get(b.rgid.value) || [];
      if (!list.some(x => x.by === by && x.raw === b.score.value)) list.push({ by, raw: b.score.value, score });
      scores.set(b.rgid.value, list);
    }
    await sleep(1000);
  }
  for (const [id, list] of scores) {
    const a = listenAlbums.get(id).album;
    a.criticCount = list.length;
    a.critics = Math.round((list.reduce((t, x) => t + x.score, 0) / list.length) * 10) / 10;
  }
}

// Score = how many people listen (log scale, so 100 -> 1,000 counts as much as
// 1,000 -> 10,000) + half the log of plays per listener (replays mean people
// love it) + a nudge from ratings where known. Christmas albums are excluded.
function scoreListening() {
  const all = [...listenAlbums.values()];
  for (const { album: a } of all) {
    a.quality = a.critics ?? (a.votes >= 3 && a.rating != null ? Math.round(a.rating * 20) / 10 : null);
  }
  const rated = all.filter(e => e.album.quality != null);
  const meanQuality = rated.length ? rated.reduce((t, e) => t + e.album.quality, 0) / rated.length : 7.5;
  const scored = [];
  for (const e of all) {
    const a = e.album;
    if (!(a.listeners >= MIN_LISTENERS)) continue;
    const replay = Math.log10(Math.max(1, (a.plays || 0) / a.listeners));
    e.score = Math.log10(a.listeners) + 0.5 * replay + (a.quality != null ? 0.15 * (a.quality - meanQuality) : 0);
    scored.push(e);
  }
  scored.sort((x, y) => y.score - x.score);
  console.error(`Listening method: ${all.length} albums, ${all.filter(e => e.album.listeners > 0).length} with listeners, ` +
    `${all.filter(e => e.album.criticCount).length} with critic scores, ${scored.length} eligible (${MIN_LISTENERS}+ listeners)`);
  return scored;
}

async function main() {
  const input = inputPath ? fs.createReadStream(inputPath) : process.stdin;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    lines++;
    try { consider(JSON.parse(line)); } catch { bad++; }
    if (lines % 500000 === 0) console.error(`…${lines.toLocaleString()} release groups read, ${kept.toLocaleString()} albums kept`);
  }
  if (!lines) throw new Error("No input lines read. Is the dump path right?");
  if (!kept) throw new Error(`Read ${lines} lines but found no usable albums. The dump format may have changed.`);

  let listenRanked = [];
  if (listenAlbums.size) {
    await addListeners();
    await addCritics();
    listenRanked = scoreListening();
    // Refuse to publish if ListenBrainz gave us nothing usable (the old charts stay up).
    if (listenRanked.length < 20) throw new Error(`Only ${listenRanked.length} albums had listening data; not publishing.`);
  }

  // Weighted score: albums with few votes are pulled toward the overall mean.
  const mean = candidates.length ? candidates.reduce((s, c) => s + c.value, 0) / candidates.length : 0;
  for (const c of candidates) c.score = (c.votes * c.value + PRIOR_VOTES * mean) / (c.votes + PRIOR_VOTES);
  candidates.sort((a, b) => b.score - a.score || b.votes - a.votes);

  const byYear = new Map();
  for (const c of [...candidates, ...listenRanked]) {
    if (!byYear.has(c.year)) byYear.set(c.year, []);
    byYear.get(c.year).push(c);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "years"), { recursive: true });

  const timeline = { generatedAt: new Date().toISOString(), dump: dumpName, minVotes: MIN_VOTES,
    listenYears: listenAlbums.size ? [LISTEN_FROM, LISTEN_TO] : null, genres: [], years: {}, albums: {} };
  const genreYears = Object.fromEntries(GENRES.map(g => [g, 0]));

  for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
    const list = byYear.get(year) || [];
    if (!list.length) continue;
    const n = isListenYear(year) ? LISTEN_TOP_N : TOP_N;
    const lists = { all: list.slice(0, n) };
    for (const g of GENRES) {
      const inGenre = list.filter(c => c.album.broad.includes(g)).slice(0, n);
      if (inGenre.length) { lists[g] = inGenre; genreYears[g]++; }
    }

    const yearFile = { year, method: isListenYear(year) ? "listening" : "community", lists: {}, albums: {} };
    timeline.years[year] = {};
    for (const [key, items] of Object.entries(lists)) {
      yearFile.lists[key] = items.map(c => c.album.id);
      for (const c of items) yearFile.albums[c.album.id] = c.album;
      timeline.years[year][key] = items[0].album.id;
      timeline.albums[items[0].album.id] = items[0].album;
    }
    fs.writeFileSync(path.join(outDir, "years", `${year}.json`), JSON.stringify(yearFile));
  }

  // Only offer genres that have albums in a reasonable number of years.
  timeline.genres = GENRES.filter(g => genreYears[g] >= 5);
  fs.writeFileSync(path.join(outDir, "timeline.json"), JSON.stringify(timeline));

  console.error(`Done: ${lines.toLocaleString()} release groups read (${bad} unreadable), ${kept.toLocaleString()} rated albums, ` +
    `${Object.keys(timeline.years).length} years, genres: ${timeline.genres.join(", ")}`);
  for (let y = LISTEN_FROM; y <= LISTEN_TO; y++) {
    const ids = timeline.years[y] ? JSON.parse(fs.readFileSync(path.join(outDir, "years", `${y}.json`))).lists.all : [];
    console.error(`  ${y}: ${ids.length} albums in the main chart`);
  }
}

main().catch(err => { console.error(err.message); process.exit(1); });
