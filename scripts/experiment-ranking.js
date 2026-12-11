#!/usr/bin/env node
// Experiment: compare three ways of combining critic scores (Wikidata) with
// listener counts (ListenBrainz) and MusicBrainz ratings, for ONE year.
//
//   <release-group dump lines on stdin> | node scripts/experiment-ranking.js 1960
//
// Writes experiments/ranking-<year>.json and prints a summary.

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const YEAR = Number(process.argv[2] || 1960);
const UA = "listenography-charts/0.1 (personal music site; GitHub Actions)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.error(...a);

// ---------- 1. All studio albums from the year, from the MusicBrainz dump ----------

async function readAlbums() {
  const albums = new Map();
  const yearPattern = new RegExp(`"first-release-date"\\s*:\\s*"${YEAR}`);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!yearPattern.test(line)) continue; // cheap pre-filter before parsing JSON
    let rg;
    try { rg = JSON.parse(line); } catch { continue; }
    if (rg["primary-type"] !== "Album" || (rg["secondary-types"] || []).length) continue;
    if ((rg["first-release-date"] || "").slice(0, 4) !== String(YEAR)) continue;
    const credit = rg["artist-credit"] || [];
    const genres = (rg.genres?.length ? rg.genres : rg.tags || [])
      .filter(g => (g.count ?? 1) > 0).sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, 3).map(g => g.name);
    albums.set(rg.id, {
      id: rg.id,
      title: rg.title,
      artist: credit.map(c => (c.name || "") + (c.joinphrase || "")).join(""),
      artistId: credit[0]?.artist?.id || null,
      date: rg["first-release-date"],
      genres,
      mbRating: rg.rating?.value ?? null,      // 0–5
      mbVotes: rg.rating?.["votes-count"] || 0,
      listeners: null, listens: null,
      critics: [],                               // [{ by, raw, score10 }]
    });
  }
  return albums;
}

// ---------- 2. Listener counts from ListenBrainz ----------

async function addListenBrainz(albums) {
  const ids = [...albums.keys()];
  let firstLogged = false, ok = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch("https://api.listenbrainz.org/1/popularity/release-group", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA },
        body: JSON.stringify({ release_group_mbids: chunk }),
      });
      if (res.status !== 429 && res.status < 500) break;
      const wait = Number(res.headers.get("X-RateLimit-Reset-In")) || 5;
      await sleep(wait * 1000);
    }
    if (!res.ok) { log(`ListenBrainz ${res.status}: ${(await res.text()).slice(0, 300)}`); continue; }
    const data = await res.json();
    if (!firstLogged) { log("ListenBrainz sample:", JSON.stringify(data).slice(0, 400)); firstLogged = true; }
    const rows = Array.isArray(data) ? data : data.payload || data.release_groups || [];
    for (const row of rows) {
      const a = albums.get(row.release_group_mbid);
      if (!a) continue;
      a.listeners = row.total_user_count ?? null;
      a.listens = row.total_listen_count ?? null;
      if (a.listeners != null) ok++;
    }
    const remaining = Number(res.headers.get("X-RateLimit-Remaining"));
    await sleep(remaining === 0 ? (Number(res.headers.get("X-RateLimit-Reset-In")) || 5) * 1000 : 400);
  }
  log(`ListenBrainz: listener counts for ${ok} of ${ids.length} albums`);
}

// ---------- 3. Critic scores from Wikidata ("review score", P444) ----------

const GRADES = { "A+": 10, A: 9.3, "A-": 8.7, "B+": 8.3, B: 7.7, "B-": 7.3, "C+": 6.7, C: 6.3, "C-": 5.7, "D+": 5.3, D: 4.7, "D-": 4.3, E: 2, F: 2 };

// Wikidata often stores a bare number ("4.5", "96"); the scale depends on who
// wrote the review. Known scales, matched against the reviewer's name:
const SCALES = [
  [/penguin guide to jazz/, 4],
  [/metacritic|anydecentmusic/, 100],
  [/pitchfork|nme|popmatters|exclaim|drowned in sound|line of best fit|clash|spin|uncut|the skinny|resident advisor|ultimate guitar/, 10],
  [/allmusic|rolling stone|musichound|encyclopedia of popular music|guardian|mojo|^q$|q magazine|telegraph|independent|sputnikmusic|down ?beat|record collector|slant|musicomh|tiny mix tapes|the times|evening standard|virgin encyclopedia|jazz|great rock discography|kerrang|record mirror|blender|the observer|financial times|irish times|consequence/, 5],
];

function parseScore(raw, by = "") {
  const s = String(raw).trim().replace(/\s+/g, "").replace(",", ".");
  let m = s.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);           // 4.5/5, 88/100, 9/10
  if (m && Number(m[2]) > 0) return Math.min(10, (Number(m[1]) / Number(m[2])) * 10);
  if (/^[★☆½]+$/.test(s)) {                                         // ★★★★½
    const full = (s.match(/★/g) || []).length, half = s.includes("½") ? 0.5 : 0;
    const total = full + half + (s.match(/☆/g) || []).length;
    return ((full + half) / (total >= 5 ? total : 5)) * 10;
  }
  if (GRADES[s.toUpperCase()] != null) return GRADES[s.toUpperCase()];  // A-, B+
  m = s.match(/^(\d+(?:\.\d+)?)$/);                                 // bare number
  if (m) {
    const n = Number(m[1]);
    const known = SCALES.find(([re]) => re.test(by.toLowerCase()));
    const scale = known ? known[1] : n <= 5 ? 5 : n <= 10 ? 10 : 100;  // guess if reviewer unknown
    if (n <= scale) return (n / scale) * 10;
  }
  return null;
}

async function addWikidata(albums) {
  const ids = [...albums.keys()];
  const unparsed = new Set();
  const samples = [];
  let withScores = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const query = `
      SELECT ?rgid ?score ?byLabel WHERE {
        VALUES ?rgid { ${chunk.map(id => `"${id}"`).join(" ")} }
        ?item wdt:P436 ?rgid .
        ?item p:P444 ?st . ?st ps:P444 ?score .
        OPTIONAL { ?st pq:P447 ?by . }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }`;
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch("https://query.wikidata.org/sparql", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/sparql-results+json", "User-Agent": UA },
        body: new URLSearchParams({ query }),
      });
      if (res.status !== 429 && res.status < 500) break;
      await sleep((Number(res.headers.get("Retry-After")) || 10) * 1000);
    }
    if (!res.ok) { log(`Wikidata ${res.status}: ${(await res.text()).slice(0, 300)}`); continue; }
    const data = await res.json();
    for (const b of data.results.bindings) {
      const a = albums.get(b.rgid.value);
      const raw = b.score.value;
      const by0 = b.byLabel?.value || "";
      const score10 = parseScore(raw, by0);
      if (samples.length < 60) samples.push(`${by0 || "?"}: ${raw} -> ${score10?.toFixed(1)}`);
      if (score10 == null) { unparsed.add(raw); continue; }
      const by = b.byLabel?.value || "unknown";
      if (!a.critics.some(c => c.by === by && c.raw === raw)) a.critics.push({ by, raw, score10: Math.round(score10 * 100) / 100 });
    }
    await sleep(1000);
  }
  for (const a of albums.values()) if (a.critics.length) withScores++;
  log(`Wikidata: critic scores for ${withScores} of ${ids.length} albums`);
  if (unparsed.size) log("Unparsed score formats (sample):", [...unparsed].slice(0, 25).join(" | "));
  log("Wikidata score samples (reviewer: raw -> out of 10):\n  " + samples.join("\n  "));
}

// ---------- 4. The three methods ----------

const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

function rankAll(albums) {
  const list = [...albums.values()];
  for (const a of list) {
    a.criticAvg = a.critics.length ? mean(a.critics.map(c => c.score10)) : null;
    // Quality: critics if any; otherwise MusicBrainz community rating (needs 3+ votes).
    a.quality = a.criticAvg ?? (a.mbVotes >= 3 ? a.mbRating * 2 : null);
    a.qualitySource = a.criticAvg != null ? "critics" : a.quality != null ? "community" : null;
  }
  const rated = list.filter(a => a.quality != null);
  const C = mean(rated.map(a => a.quality));
  const pct = (xs, x) => xs.filter(v => v <= x).length / xs.length;
  const qs = rated.map(a => a.quality);
  const ls = rated.map(a => Math.log10(1 + (a.listeners || 0)));
  const heard = rated.map(a => a.listeners || 0).filter(n => n > 0);
  const U = Math.max(10, median(heard));     // "enough listeners to trust the score"
  const GATE = Math.max(25, Math.round(U));  // gate for method 2

  for (const a of rated) {
    const l = Math.log10(1 + (a.listeners || 0));
    a.blend = 10 * (0.7 * pct(qs, a.quality) + 0.3 * pct(ls, l));               // 1: weighted blend of within-year percentiles
    a.gated = (a.listeners || 0) >= GATE ? a.quality : null;                      // 2: listeners gate, quality ranks
    const w = (a.listeners || 0) / ((a.listeners || 0) + U);                      // 3: popularity as confidence
    a.confident = w * a.quality + (1 - w) * C;
  }
  const top = key => rated.filter(a => a[key] != null).sort((a, b) => b[key] - a[key]).slice(0, 20).map(a => a.id);
  return {
    params: { meanQuality: +C.toFixed(2), trustListeners: U, gateListeners: GATE, blendWeights: "70% quality / 30% listeners" },
    coverage: {
      albums: list.length,
      withListeners: list.filter(a => a.listeners > 0).length,
      withCritics: list.filter(a => a.critics.length).length,
      withCommunity3: list.filter(a => a.mbVotes >= 3).length,
      withQuality: rated.length,
    },
    tops: { blend: top("blend"), gated: top("gated"), confident: top("confident") },
  };
}

async function main() {
  const albums = await readAlbums();
  log(`MusicBrainz: ${albums.size} studio albums first released in ${YEAR}`);
  if (!albums.size) throw new Error("No albums read: check the dump input.");
  await addListenBrainz(albums);
  await addWikidata(albums);
  const result = rankAll(albums);

  const keep = new Set(Object.values(result.tops).flat());
  const byListeners = [...albums.values()].sort((a, b) => (b.listeners || 0) - (a.listeners || 0)).slice(0, 40);
  for (const a of byListeners) keep.add(a.id);
  const out = { year: YEAR, generatedAt: new Date().toISOString(), ...result,
    mostListened: byListeners.map(a => a.id),
    albums: Object.fromEntries([...keep].map(id => [id, albums.get(id)])) };

  const dir = path.join(__dirname, "..", "experiments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `ranking-${YEAR}.json`), JSON.stringify(out, null, 1));

  log("\nCoverage:", JSON.stringify(result.coverage), "\nParams:", JSON.stringify(result.params));
  for (const [k, ids] of Object.entries(result.tops)) {
    log(`\nTop 20 by ${k}:`);
    ids.forEach((id, i) => { const a = albums.get(id);
      log(`  ${String(i + 1).padStart(2)}. ${a.title} — ${a.artist} | quality ${a.quality?.toFixed(1)} (${a.qualitySource}, ${a.critics.length} critics) | ${a.listeners ?? 0} listeners`); });
  }
}

main().catch(err => { console.error(err); process.exit(1); });
