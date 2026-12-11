#!/usr/bin/env node
// Builds the "best albums by year" chart data from a MusicBrainz release-group
// JSON dump (one JSON object per line), read from a file or from stdin.
//
//   node scripts/build-charts.js [path/to/release-group] [--dump NAME]
//
// Writes:
//   data/charts/timeline.json   #1 album for every year, overall and per genre
//   data/charts/years/YYYY.json top 10 for that year, overall and per genre
//
// Ranking uses MusicBrainz community ratings (0–5 stars). Ratings are sparse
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

const candidates = []; // { year, score, album }
let lines = 0, kept = 0, bad = 0;

function consider(rg) {
  if (rg["primary-type"] !== "Album") return;
  if ((rg["secondary-types"] || []).length) return; // skip live, compilations, soundtracks…
  const date = rg["first-release-date"] || "";
  const year = Number(date.slice(0, 4));
  if (!(year >= FIRST_YEAR && year <= LAST_YEAR)) return;
  const rating = rg.rating || {};
  const votes = rating["votes-count"] || 0;
  if (rating.value == null || votes < MIN_VOTES) return;

  const credit = rg["artist-credit"] || [];
  const genres = genresOf(rg);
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
      genres: genres.slice(0, 3),
      broad: GENRES.filter((g, i) => genres.some(name => genreTests[i][1].test(name))),
    },
  });
  kept++;
}

async function main() {
  const input = inputPath ? fs.createReadStream(inputPath) : process.stdin;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    lines++;
    try { consider(JSON.parse(line)); } catch { bad++; }
    if (lines % 500000 === 0) console.error(`…${lines.toLocaleString()} release groups read, ${kept.toLocaleString()} rated albums kept`);
  }
  if (!lines) throw new Error("No input lines read. Is the dump path right?");
  if (!kept) throw new Error(`Read ${lines} lines but found no rated albums. The dump format may have changed.`);

  // Optional: save every rated album, for tuning the ranking offline.
  if (process.env.CANDIDATES_OUT) {
    fs.writeFileSync(process.env.CANDIDATES_OUT, candidates.map(c => JSON.stringify({ year: c.year, value: c.value, votes: c.votes, ...c.album })).join("\n"));
  }

  // Weighted score: albums with few votes are pulled toward the overall mean.
  const mean = candidates.reduce((s, c) => s + c.value, 0) / candidates.length;
  for (const c of candidates) c.score = (c.votes * c.value + PRIOR_VOTES * mean) / (c.votes + PRIOR_VOTES);
  candidates.sort((a, b) => b.score - a.score || b.votes - a.votes);

  const byYear = new Map();
  for (const c of candidates) {
    if (!byYear.has(c.year)) byYear.set(c.year, []);
    byYear.get(c.year).push(c);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "years"), { recursive: true });

  const timeline = { generatedAt: new Date().toISOString(), dump: dumpName, minVotes: MIN_VOTES, genres: [], years: {}, albums: {} };
  const genreYears = Object.fromEntries(GENRES.map(g => [g, 0]));

  for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
    const list = byYear.get(year) || [];
    if (!list.length) continue;
    const lists = { all: list.slice(0, TOP_N) };
    for (const g of GENRES) {
      const inGenre = list.filter(c => c.album.broad.includes(g)).slice(0, TOP_N);
      if (inGenre.length) { lists[g] = inGenre; genreYears[g]++; }
    }

    const yearFile = { year, lists: {}, albums: {} };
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
}

main().catch(err => { console.error(err.message); process.exit(1); });
