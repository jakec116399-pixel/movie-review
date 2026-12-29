#!/usr/bin/env node
// Builds the "best albums by year" charts from a MusicBrainz release-group
// JSON dump (one JSON object per line), read from a file or from stdin.
//
//   node scripts/build-charts.js [path/to/release-group] [--dump NAME]
//   node scripts/build-charts.js --from-metrics
//
// Every run saves the numbers it collected for each year's strongest albums
// to sources/metrics/YYYY.json.gz. With --from-metrics the script skips the
// dump and the web lookups and re-ranks from those saved numbers in seconds,
// which is how weighting changes are tried out.
//
// Environment:
//   YEARS="1965,1975"   only build these years and write a preview report
//                       (reports/chart-preview.md) instead of the charts
//
// Writes data/charts/timeline.json, data/charts/years/YYYY.json (format in
// docs/chart-data.md) and reports/chart-build.md (coverage numbers).
//
// How albums are ranked ("fusion" method)
// ----------------------------------------
// 1. Every studio album from the dump (no live albums, compilations,
//    soundtracks…) that someone has tagged or rated is a candidate.
// 2. ListenBrainz says how many people listen to each candidate.
// 3. The strongest candidates of each year (by listeners and ratings, plus the
//    strongest per genre) are looked up on Wikidata: how many Wikipedias have
//    an article, awards and nominations (Grammys, Mercury…), the National
//    Recording Registry and Grammy Hall of Fame, best-of lists (Rolling Stone
//    500, 1001 Albums…), certifications and sales, and critic review scores.
//    Their English Wikipedia articles add the "Professional ratings" review
//    scores and the best-of lists and honours the article mentions.
// 4. Each signal becomes a 0–1 value (listeners and Wikipedia coverage on a
//    log scale from the year's median to its best album, so a big lead still
//    counts), and the weighted sum (× 100) is the chart score. Albums Wikidata calls a
//    compilation, live album or soundtrack are dropped, and one artist can
//    take at most a few places per list.

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const FIRST_YEAR = 1950;
const LAST_YEAR = new Date().getFullYear();
const TOP_N = { 1950: 40, 1970: 60, 1980: 80, 1990: 100 };
const topNFor = y => TOP_N[Math.max(...Object.keys(TOP_N).map(Number).filter(k => k <= y))];
const artistCapFor = n => (n <= 40 ? 2 : 3);

// Awards don't count in the score: albums within this share of each other's
// score are ordered by their award points instead.
// Awards only settle genuine ties: an album with more award points moves above
// albums scoring within TIEBREAK points of it (0–100 scale). It was 2%, but with
// every part a percentile the top albums sit within 2% of each other, so awards
// were deciding the very top.
const TIEBREAK = 0.3;
const SAMPLE_YEARS = process.env.YEARS ? new Set(process.env.YEARS.split(",").map(s => Number(s.trim()))) : null;
const UA = "listenography-charts/0.3 (personal music site; GitHub Actions)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isChristmas = (title, genres) => /\bchristmas\b|\bxmas\b/i.test(title) || genres.some(g => /christmas|holiday/.test(g));
// US-only and other repackaged albums that MusicBrainz and Wikidata list as regular albums.
const KNOWN_COMPILATIONS = /^the beatles — (introducing… the beatles|meet the beatles!|the beatles’ second album|something new|beatles ’65|the early beatles|beatles vi|yesterday and today|hey jude)$|^the rolling stones — (12 x 5|the rolling stones, now!|december’s children \(and everybody’s\)|big hits \(high tide and green grass\)|flowers|england’s newest hit makers)$/i;
// Re-recordings of an earlier album ("Red (Taylor’s Version)") are reviewed like new
// records but aren't new albums, so they stay out of their year's charts.
const RERECORDING = /\((?:taylor[’'‘]s version|re-?recorded(?: version)?)\)/i;
const COMPILATION_TITLE = /\b(greatest hits|best of|the very best|golden hits|all the hits|biggest hits|super hits|hit collection|the essential|anthology|the (definitive |ultimate |complete )?collection|the singles|\d+ (greatest|golden) hits)\b/i;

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
let dumpName = dumpIdx >= 0 ? args.splice(dumpIdx, 2)[1] : null;
const flag = name => { const i = args.indexOf(name); return i >= 0 && args.splice(i, 1).length > 0; };
const FROM_METRICS = flag("--from-metrics");
const REFRESH_WIKIPEDIA = flag("--refresh-wikipedia");
const zlib = require("zlib");
const metricsDir = path.join(__dirname, "..", "sources", "metrics");
const inputPath = args[0];
const root = path.join(__dirname, "..");
const outDir = path.join(root, "data", "charts");
const reportPath = path.join(root, "reports", SAMPLE_YEARS ? "chart-preview.md" : "chart-build.md");

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const genreTests = GENRES.map(g => new RegExp(`(^|[^a-z&])${escapeRe(g)}($|[^a-z&])`));

// An album's chart genres come from the same top 3 genres its page shows, so
// a weak 4th–6th tag ("rock" on an exotica record) can't put it in a chart.
const broadOf = genres => GENRES.filter((g, i) => genres.slice(0, 3).some(name => genreTests[i].test(name)));

function genresOf(rg) {
  // Prefer official genres; fall back to free-form tags.
  return (rg.genres && rg.genres.length ? rg.genres : rg.tags || [])
    .filter(x => x && x.name && (x.count ?? 1) > 0)
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .slice(0, 6)
    .map(x => x.name.toLowerCase());
}

// ---------- 1. Read the dump ----------

const albums = new Map(); // id -> candidate
let lines = 0, bad = 0, studio = 0;

function consider(rg) {
  if (rg["primary-type"] !== "Album") return;
  if ((rg["secondary-types"] || []).length) return; // live, compilation, soundtrack…
  const date = rg["first-release-date"] || "";
  const year = Number(date.slice(0, 4));
  if (!(year >= FIRST_YEAR && year <= LAST_YEAR)) return;
  if (SAMPLE_YEARS && !SAMPLE_YEARS.has(year)) return;
  studio++;
  const rating = rg.rating || {};
  const votes = rating["votes-count"] || 0;
  const genres = genresOf(rg);
  if (!genres.length && !votes) return; // nobody has tagged or rated it
  const title = rg.title || "";
  if (isChristmas(title, genres) || COMPILATION_TITLE.test(title) || RERECORDING.test(title)) return;
  const credit = rg["artist-credit"] || [];
  if (KNOWN_COMPILATIONS.test(`${credit.map(c => (c.name || "") + (c.joinphrase || "")).join("")} — ${title}`.replace(/'/g, "’").replace(/×/g, "x"))) return;
  albums.set(rg.id, {
    id: rg.id,
    title,
    artist: credit.map(c => (c.name || c.artist?.name || "") + (c.joinphrase || "")).join("") || "Unknown artist",
    artistId: credit[0]?.artist?.id || null,
    year,
    date,
    genres: genres.slice(0, 3),
    broad: broadOf(genres),
    rating: rating.value != null ? Number(rating.value) : null,
    votes,
    listeners: 0, plays: 0,
  });
}

// ---------- HTTP helpers ----------

async function request(url, opts, label) {
  for (let attempt = 0; attempt < 6; attempt++) {
    let res;
    try {
      res = await fetch(url, { ...opts, headers: { "User-Agent": UA, ...(opts.headers || {}) } });
    } catch (err) {
      await sleep(5000 * (attempt + 1));
      continue;
    }
    if (res.ok) return res;
    if (res.status !== 429 && res.status < 500) throw new Error(`${label} returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const wait = Number(res.headers.get("Retry-After")) || Number(res.headers.get("X-RateLimit-Reset-In")) || 5 * (attempt + 1);
    await sleep(wait * 1000);
  }
  throw new Error(`${label} kept refusing requests`);
}

async function pool(items, size, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await worker(items[next++]);
  }));
}

// ---------- 2. ListenBrainz listeners ----------

async function addListeners() {
  const ids = [...albums.keys()];
  let done = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const res = await request("https://api.listenbrainz.org/1/popularity/release-group",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ release_group_mbids: ids.slice(i, i + 100) }) }, "ListenBrainz");
    const data = await res.json();
    for (const row of Array.isArray(data) ? data : []) {
      const a = albums.get(row.release_group_mbid);
      if (!a) continue;
      a.listeners = row.total_user_count || 0;
      a.plays = row.total_listen_count || 0;
    }
    const left = Number(res.headers.get("X-RateLimit-Remaining"));
    if (left === 0) await sleep((Number(res.headers.get("X-RateLimit-Reset-In")) || 5) * 1000);
    if (++done % 500 === 0) console.error(`…ListenBrainz: ${done * 100} of ${ids.length} albums`);
  }
}

// ---------- 3. Shortlist ----------

// Rough strength used only to decide which albums are worth looking up on Wikidata.
const prelim = a => Math.log10(1 + a.listeners) + 0.5 * Math.log10(1 + a.votes);

function groupByYear(list) {
  const m = new Map();
  for (const a of list) {
    if (!m.has(a.year)) m.set(a.year, []);
    m.get(a.year).push(a);
  }
  return m;
}

function shortlist() {
  const keep = new Set();
  for (const [year, list] of groupByYear([...albums.values()])) {
    const n = topNFor(year);
    list.sort((x, y) => prelim(y) - prelim(x));
    list.slice(0, Math.max(800, 8 * n)).forEach(a => keep.add(a.id));
    for (const g of GENRES) list.filter(a => a.broad.includes(g)).slice(0, 3 * n).forEach(a => keep.add(a.id));
  }
  return [...keep];
}

// ---------- 4. Wikidata ----------

async function sparql(query) {
  const res = await request("https://query.wikidata.org/sparql",
    { method: "POST", body: new URLSearchParams({ query }),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/sparql-results+json" } }, "Wikidata");
  return (await res.json()).results.bindings;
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

const NOT_STUDIO = /compilation|greatest hits|live album|soundtrack|remix album|box set|video album|extended play|cover album|tribute album/i;
const NOT_LIST = /chronological order|discography|'s albums|albums by /i;
const LISTY = /greatest|best albums|best \d+|\b\d{2,4} albums|1001|essential|all time|top \d+|must hear|definitive|classic albums|albums of the (decade|year|century)/i;

function honorKind(prop, label) {
  if (/national recording registry/i.test(label)) return "registry";
  if (/hall of fame/i.test(label)) return "hall-of-fame";
  if (prop === "P1411") return "nomination";
  if (/certification|^(gold|platinum|diamond|multi-platinum)\b|\b(gold|platinum|diamond) (record|album|disc)\b/i.test(label)) return "certification";
  if (prop === "P166") return "award";
  if (LISTY.test(label) && !NOT_LIST.test(label)) return "list";
  return null; // other "part of"/"described by" entries, e.g. encyclopedias
}

// Points per honour. Major awards (Album of the Year, Mercury…) count most;
// genre awards and certifications from any one country count a little.
const HONOR_POINTS = { registry: 10, "hall-of-fame": 7, award: 3, nomination: 1, list: 4 };
const certPoints = label => (/diamond/i.test(label) ? 3 : /multi|double|triple|\d\s*[x×]\s*platinum/i.test(label) ? 2 : /platinum/i.test(label) ? 1.5 : 0.5);
const MAJOR_AWARD = /grammy award for album of the year|mercury prize|polar music prize|brit award for (british )?album of the year|pulitzer prize for music/i;

async function addWikidata(ids) {
  const batches = [];
  for (let i = 0; i < ids.length; i += 250) batches.push(ids.slice(i, i + 250));
  let done = 0;
  await pool(batches, 3, async batch => {
    const values = `VALUES ?rgid { ${batch.map(id => `"${id}"`).join(" ")} }`;
    const basics = await sparql(`SELECT ?rgid ?links ?article (GROUP_CONCAT(DISTINCT ?typeLabel; separator="|") AS ?types) WHERE {
        ${values} ?item wdt:P436 ?rgid ; wikibase:sitelinks ?links .
        OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }
        OPTIONAL { ?item wdt:P31 ?type . ?type rdfs:label ?typeLabel . FILTER(lang(?typeLabel) = "en") }
      } GROUP BY ?rgid ?links ?article`);
    const statements = await sparql(`SELECT ?rgid ?p ?vLabel WHERE {
        ${values} VALUES ?p { wdt:P166 wdt:P1411 wdt:P361 wdt:P1343 wdt:P1435 }
        ?item wdt:P436 ?rgid ; ?p ?v . ?v rdfs:label ?vLabel . FILTER(lang(?vLabel) = "en")
      }`);
    const units = await sparql(`SELECT ?rgid (MAX(?u) AS ?units) WHERE { ${values} ?item wdt:P436 ?rgid ; wdt:P2664 ?u . } GROUP BY ?rgid`);
    const reviews = await sparql(`SELECT ?rgid ?score ?byLabel WHERE {
        ${values} ?item wdt:P436 ?rgid . ?item p:P444 ?st . ?st ps:P444 ?score .
        OPTIONAL { ?st pq:P447 ?by . ?by rdfs:label ?byLabel . FILTER(lang(?byLabel) = "en") }
      }`);
    for (const b of basics) {
      const a = albums.get(b.rgid.value);
      if (!a) continue;
      a.wikipedias = Math.max(a.wikipedias || 0, Number(b.links.value) || 0);
      if (b.article) a.wikipedia = fixWikipedia(b.article.value);
      const types = (b.types?.value || "").split("|");
      if (types.some(t => NOT_STUDIO.test(t)) && !types.some(t => /studio album/i.test(t))) a.notStudio = true;
    }
    for (const b of statements) {
      const a = albums.get(b.rgid.value);
      if (!a) continue;
      const label = b.vLabel.value;
      const kind = honorKind(b.p.value.split("/").pop(), label);
      if (!kind) continue;
      a.honors = a.honors || [];
      if (!a.honors.some(h => h.label === label && h.kind === kind)) a.honors.push({ label, kind });
    }
    for (const b of units) {
      const a = albums.get(b.rgid.value);
      if (a) a.sales = Number(b.units.value) || null;
    }
    const scores = new Map();
    for (const b of reviews) {
      const by = b.byLabel?.value || "";
      const score = parseScore(b.score.value, by);
      if (score == null) continue;
      const list = scores.get(b.rgid.value) || [];
      if (!list.some(x => x.by === by && x.raw === b.score.value)) list.push({ by, raw: b.score.value, score });
      scores.set(b.rgid.value, list);
    }
    for (const [id, list] of scores) {
      const a = albums.get(id);
      if (a) addReviews(a, list.map(x => ({ by: x.by, score: x.score })));
    }
    await sleep(300);
    if (++done % 40 === 0) console.error(`…Wikidata: ${Math.min(done * 250, ids.length)} of ${ids.length} albums`);
  });
}

// Critic reviews from all sources, one per publication.
const reviewerKey = by => by.toLowerCase().replace(/^the /, "").replace(/[^a-z0-9]/g, "");
// Sites that average other reviews (Metacritic, AnyDecentMusic?, Album of the
// Year…) are not critics: counting them would count the same reviews twice.
const AGGREGATOR = /^(?:the\s+)?(?:metacritic|any ?decent ?music\??|album of the year|aoty|rate ?your ?music|rym|best ?ever ?albums|acclaimed music)$/i;
const isAggregator = by => AGGREGATOR.test(String(by || "").replace(/\{\{[^|}]*\|([^}]*)\}\}/g, "$1").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/['"]/g, "").trim());

function addReviews(a, list) {
  a.reviews = (a.reviews || []).filter(x => !isAggregator(x.by));
  for (const r of list) {
    const key = reviewerKey(r.by);
    if (r.score == null || isAggregator(r.by) || (key && a.reviews.some(x => reviewerKey(x.by) === key))) continue;
    a.reviews.push({ by: r.by, score: Math.round(r.score * 100) / 100 });
  }
  a.criticCount = a.reviews.length;
  a.critics = a.reviews.length ? a.reviews.reduce((t, x) => t + x.score, 0) / a.reviews.length : undefined;
}

// ---------- 4b. Wikipedia: review scores and best-of lists ----------
// Most English album articles have a "Professional ratings" box (AllMusic,
// Rolling Stone, Pitchfork, Christgau…), and their text says when an album was
// named in Rolling Stone's 500 Greatest Albums, 1001 Albums You Must Hear…

// Finds "{{Name ...}}" templates in wikitext, handling nested templates.
function templates(text, nameRe) {
  const out = [];
  text = text.replace(/<!--[\s\S]*?-->/g, ""); // "{{Music ratings <!-- Reviewers --> |rev1=…" hid the box
  const re = new RegExp(`\\{\\{\\s*(${nameRe})\\s*[|}]`, "gi");
  let m;
  while ((m = re.exec(text))) {
    let depth = 0, i = m.index;
    for (; i < text.length - 1; i++) {
      if (text[i] === "{" && text[i + 1] === "{") { depth++; i++; }
      else if (text[i] === "}" && text[i + 1] === "}") { depth--; i++; if (!depth) break; }
    }
    out.push(text.slice(m.index + 2, i - 1));
    re.lastIndex = i;
  }
  return out;
}

// Splits template content on top-level "|" into { name: value } (and numbered args).
function templateParams(body) {
  const parts = [];
  let depth = 0, cur = "";
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === "{{" || two === "[[") { depth++; cur += two; i++; continue; }
    if (two === "}}" || two === "]]") { depth--; cur += two; i++; continue; }
    if (body[i] === "|" && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += body[i];
  }
  parts.push(cur);
  const params = {};
  parts.slice(1).forEach((p, i) => {
    const eq = p.indexOf("=");
    if (eq > 0 && !p.slice(0, eq).includes("{")) params[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim();
    else params[String(i + 1)] = p.trim();
  });
  return params;
}

const cleanWiki = s => s
  .replace(/<ref[^>]*\/>/gi, "").replace(/<ref[\s\S]*?<\/ref>/gi, "").replace(/<!--[\s\S]*?-->/g, "")
  .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/'{2,}/g, "").replace(/<[^>]+>/g, "").trim();

function ratingValue(raw) {
  let s = raw.replace(/<ref[^>]*\/>/gi, "").replace(/<ref[\s\S]*?<\/ref>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  // {{Rating|4.5|5}} -> 4.5/5; other templates (e.g. {{sfn}}) are dropped.
  s = s.replace(/\{\{\s*rating\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)[^}]*\}\}/gi, "$1/$2").replace(/\{\{[^{}]*\}\}/g, "");
  s = cleanWiki(s).replace(/[–—−]/g, "-");
  const m = s.match(/\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?|\b[A-E][+-]?(?![a-z])|[★☆½]+/);
  return m ? m[0].replace(/\s+/g, "") : null;
}

function reviewsFromWikitext(text) {
  const reviews = [];
  for (const body of templates(text, "music ratings|album ratings|album reviews")) {
    const p = templateParams(body);
    for (const [k, v] of Object.entries(p)) {
      const m = k.match(/^rev(\d+)$/);
      if (!m || !v) continue;
      const by = cleanWiki(v);
      const raw = ratingValue(p[`rev${m[1]}score`] || "");
      const score = raw && parseScore(raw, by);
      if (by && score != null) reviews.push({ by, score });
    }
    for (const [k, by] of [["mc", "Metacritic"], ["adm", "AnyDecentMusic?"], ["aotya", "Album of the Year"]]) {
      const raw = p[k] && ratingValue(p[k]);
      const score = raw && parseScore(raw, by);
      if (score != null) reviews.push({ by, score });
    }
  }
  return reviews;
}

// Best-of lists and honours mentioned in the article text.
const ARTICLE_HONORS = [
  [/500 Greatest Albums of All Time/i, "Rolling Stone's 500 Greatest Albums of All Time", "list"],
  [/1001 Albums You Must Hear/i, "1001 Albums You Must Hear Before You Die", "list"],
  [/Grammy Hall of Fame/i, "Grammy Hall of Fame", "hall-of-fame"],
  [/National Recording Registry/i, "National Recording Registry", "registry"],
  [/All-TIME 100 Albums|Time'?s? (list of the )?100 (best|greatest) albums/i, "Time's All-Time 100 Albums", "list"],
  [/Pitchfork[^.\n]{0,120}(best|greatest|top \d+) albums of the (19|20)\d0s/i, "Pitchfork's best albums of the decade", "list"],
  [/NME[^.\n]{0,80}(500 )?greatest albums of all time/i, "NME's greatest albums of all time", "list"],
  [/Apple Music(?:'?s|:)? (?:The )?100 Best Albums/i, "Apple Music 100 Best Albums", "list"],
];

function honorsFromWikitext(text) {
  const prose = cleanWiki(text.replace(/\{\{[^{}]*\}\}/g, " "));
  return ARTICLE_HONORS.filter(([re]) => re.test(prose)).map(([, label, kind]) => ({ label, kind }));
}

// ---------- 4c2. Best-of lists for longevity ----------
// Every best-of list the album's article names, with its year and rank:
// from "Accolades"/"Rankings" tables, and from sentences about the big lists
// (Rolling Stone 500, 1001 Albums, NME 500, Pitchfork's decade lists, Time's
// All-TIME 100, Apple Music 100). Returns [{ name, year, rank|null, size, span }].

// Rows of a wikitable as arrays of cell text, carrying "rowspan" cells down.
// Formatting templates around a table cell's text ({{center|17}}, {{nts|5}},
// {{sort|key|text}}) keep their text; any other template is dropped.
const unwrapCellTemplates = c => c
  .replace(/\{\{\s*(?:center|centre|nts|ntsh|nowrap|small|big|left|right)\s*\|\s*([^{}|]*?)\s*\}\}/gi, "$1")
  .replace(/\{\{\s*(?:sort|sortname)\s*\|[^{}|]*\|\s*([^{}|]*?)\s*\}\}/gi, "$1");

function wikiTableRows(table) {
  const rows = [], carry = [];
  for (const raw of table.split(/\n\|-[^\n]*/).slice(1)) {
    const cells = [];
    for (let c of raw.replace(/^\s*\n/, "").split(/\n[|!]|\|\||!!/)) {
      c = c.replace(/^[|!]/, "");
      if (!c.trim() && !cells.length) continue;
      const span = c.match(/^\s*(?:[a-z-]+="?[^|"]*"?\s*)*rowspan="?(\d+)"?[^|]*\|(?!\|)/i);
      const attrs = c.match(/^\s*(?:[a-z-]+=(?:"[^"]*"|[^\s|]*)\s*)+\|(?!\|)/i);
      const text = cleanWiki(unwrapCellTemplates(attrs ? c.slice(attrs[0].length) : c).replace(/\{\{[^{}]*\}\}/g, " ")).replace(/\s+/g, " ").trim();
      cells.push({ text, span: span ? Number(span[1]) : 1 });
    }
    const row = [];
    let i = 0;
    for (let col = 0; i < cells.length || carry[col]?.left > 0; col++) {
      if (carry[col]?.left > 0) { row.push(carry[col].text); carry[col].left--; continue; }
      const cell = cells[i++];
      if (!cell) break;
      row.push(cell.text);
      if (cell.span > 1) carry[col] = { text: cell.text, left: cell.span - 1 };
    }
    rows.push(row);
  }
  return rows;
}

const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20 };
const CARDINALS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
// "number one" … "number twenty" in words, as in "placed it at number one".
const wordRanksIn = s => [...s.matchAll(/\b(?:number|no\.)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b(?!-)/gi)]
  .map(m => ({ at: m.index, rank: CARDINALS[m[1].toLowerCase()] }));
const ranksIn = s => [...wordRanksIn(s), ...[...s.matchAll(/\b(?:number|no\.?|#)\s*(\d{1,4})\b|\b(\d{1,4})(?:st|nd|rd|th)\b(?! (?:edition|time|anniversary|annual|century))|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth)\b(?! (?:edition|time|album|studio|single))/gi)]
  .map(m => ({ at: m.index, rank: Number(m[1] || m[2]) || ORDINALS[(m[3] || "").toLowerCase()] }))].filter(x => x.rank >= 1 && x.rank <= 1001)
  .sort((a, b) => a.at - b.at);
// For list editions, also bare numbers that name a place: "221 in a 2012
// revised list and 73 in another revised list published in 2020".
const editionRanksIn = s => [...ranksIn(s), ...[...s.matchAll(/(?<![\d,.$£€-]|(?:number|no\.?|#)\s*)\b(\d{1,3})(?=\s+(?:in|on)\s+(?:a|an|another|the|its|their|\d{4}|Rolling Stone)\b)/gi)]
  .map(m => ({ at: m.index, rank: Number(m[1]) }))].filter(x => x.rank >= 1 && x.rank <= 500)
  .sort((a, b) => a.at - b.at).filter((x, i, all) => !i || all[i - 1].at !== x.at);
const yearsIn = s => [...s.matchAll(/\b(19[5-9]\d|20[0-3]\d)\b/g)].map(m => ({ at: m.index, year: Number(m[1]) }));

// When Pitchfork published its decade lists. An article that doesn't say which
// edition gets the first one; a decade with no list yet gets its last year.
const PITCHFORK_DECADE_EDITIONS = { 1960: [2017], 1970: [2004], 1980: [2002, 2018], 1990: [1999, 2003, 2022], 2000: [2009], 2010: [2019] };
const decadeListYear = decade => (PITCHFORK_DECADE_EDITIONS[decade] || [decade + 9])[0];
// When the article names no year, the list as it stands now: its latest edition.
const latestDecadeListYear = decade => (PITCHFORK_DECADE_EDITIONS[decade] || [decade + 9]).filter(y => y <= new Date().getFullYear()).pop() || decade + 9;

// The big lists, found in the article's sentences.
const KNOWN_LISTS = [
  // NME's all-time lists (1985, 2003, 2013) are one list: `group` averages them.
  { name: "NME's All Time Top 100 Albums", group: "NME", re: /\bNME\b[^.]{0,120}(?:All[- ]Times? Top 100 Albums|Top 100 Albums of All Time)/i, size: 100, year: 1985 },
  { name: "NME's 100 Best Albums of All Time", group: "NME", re: /\bNME\b[^.]{0,120}\b100 (?:Best|Greatest) Albums(?: of All Time| Ever)?\b(?! of (?:the )?(?:19|20)?\d0s| of \d{4})/i, not: /British|Metal|decade|Nineties|Eighties|Seventies|Sixties|Debut|Indie|of the Year/i, size: 100, year: 2003 },
  { name: "NME's 500 Greatest Albums of All Time", group: "NME", re: /\bNME\b[^.]{0,150}(?<!\b100 )(500 )?greatest albums of all time|greatest albums of all time[^.]{0,80}\bNME\b/i, size: 500, year: 2013 },
  { name: "Colin Larkin's All Time Top 1000 Albums", re: /Top 1000 Albums/i, not: /worst/i, size: 1000, year: 2000, years: [1994, 1998, 2000] },
  { name: "The Guardian's 100 Best Albums Ever", re: /Guardian[^.]{0,120}100 Best Albums Ever|100 Best Albums Ever[^.]{0,60}Guardian/i, size: 100, year: 1997 },
  { name: "Rolling Stone's 500 Greatest Albums of All Time", re: /500 Greatest Albums of All Time/i, not: /NME|Rock Hard|Metal|Spin/i, size: 500, editions: [2003, 2012, 2020] },
  { name: "1001 Albums You Must Hear Before You Die", re: /1001 Albums You Must Hear/i, size: 1001, year: 2005, unranked: true },
  { name: "Time's All-TIME 100 Albums", re: /All-?TIME 100 Albums|Time'?s? (list of the )?100 (best|greatest) albums/i, size: 100, year: 2006, unranked: true },
  { name: "Apple Music 100 Best Albums", re: /Apple Music(?:'?s|:)? (?:The )?100 Best Albums/i, size: 100, year: 2024 },
  { name: "Pitchfork's best albums of the decade", re: /Pitchfork[^.]{0,150}(albums of the (?:19|20)?\d0s|of the decade)|albums of the (?:19|20)?\d0s[^.]{0,30}\bby (?:the music (?:website|publication) )?Pitchfork/i, size: 200, decade: true },
];

// A footnote that cites one of the big lists ("…and Pitchfork fourth.<ref>{{cite
// web|title=The 200 Best Albums of the 2010s|work=Pitchfork}}</ref>") puts that
// list's name in the sentence as ⟦Pitchfork: The 200 Best Albums of the 2010s⟧,
// before the full stop, so a sentence that names only the publication still
// says which list. Other footnotes are dropped as before.
function refListNotes(text) {
  // A field's value runs to the next "|" outside a link ("publisher=[[Orion|Cassell]]").
  const field = (body, name) => cleanWiki((body.match(new RegExp(`\\|\\s*(?:${name})\\s*=\\s*((?:\\[\\[[^\\]]*\\]\\]|[^|}])*)`, "i")) || [])[1] || "").replace(/["“”\[\]{}]/g, "").trim();
  return text.replace(/([.,;:])?(\s*)<ref(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/ref>/gi, (m, punct, sp, body) => {
    const title = field(body, "title");
    const work = field(body, "work|website|magazine|newspaper|publisher");
    const note = `${work ? work + ": " : ""}${title}`;
    const known = title && KNOWN_LISTS.some(L => L.re.test(note) && !(L.not && L.not.test(note.replace(L.re, "")) && !/Rolling Stone/i.test(note)));
    return known ? ` ⟦${note.replace(/[.⟦⟧]/g, "")}⟧${punct || ""}${sp}` : `${punct || ""}${sp}`;
  });
}

function proseSentences(text) {
  const prose = cleanWiki(refListNotes(text).replace(/\{\{[^{}]*\}\}/g, " ").replace(/\{\|[\s\S]*?\n\|\}/g, " ")).replace(/&nbsp;|\u00a0/g, " ");
  // A paragraph is one line in wikitext, so a sentence never runs on into a
  // heading, track listing or the next paragraph.
  return prose.split(/\n+/).flatMap(p => p.split(/(?<=[.!?]["”']?)\s+(?=[A-Z"'(])/)).filter(x => x.trim());
}

function listsFromWikitext(text, albumYear) {
  const out = [];
  const add = e => { if (e.year && e.year - albumYear >= 0) out.push(e); };
  // 1. Accolades / Rankings tables: a "Year" column and a "Rank" column.
  for (const [heading, body] of sections(text)) {
    if (!/accolade|ranking|list|legacy|reception|recognition|critic/i.test(heading)) continue;
    for (const table of body.match(/\{\|[\s\S]*?\n\|\}/g) || []) {
      // Column names: the first block of "!" header cells (not row headers).
      const headBlock = table.split(/\n\|-[^\n]*/).find(b => /^\s*!(?!\s*scope="?row)/m.test(b) && !/^\s*\|(?!\+)/m.test(b)) || "";
      const head = headBlock.split(/\n!|!!/).slice(1).map(h => cleanWiki(unwrapCellTemplates(h.replace(/^\s*(?:[a-z-]+=(?:"[^"]*"|[^\s|]*)\s*)*\|(?!\|)/i, "")).replace(/\{\{[^{}]*\}\}/g, "")).trim().toLowerCase());
      const yi = head.findIndex(h => /^year|date/.test(h)), ri = head.findIndex(h => /rank|position|place/.test(h));
      const ni = head.findIndex(h => /accolade|list|title|award/.test(h)), pi = head.findIndex(h => /publication|source|publisher|critic|magazine|organi[sz]ation|outlet|website|^work|writer|author/.test(h));
      if (yi < 0 || ri < 0 || ni < 0) continue;
      for (const row of wikiTableRows(table)) {
        if (row.length < head.length - 1) continue;
        const name = `${pi >= 0 ? row[pi] + ": " : ""}${row[ni] || ""}`.replace(/["“”]/g, "").trim();
        const year = Number((row[yi] || "").match(/(19|20)\d\d/)?.[0]);
        const rank = Number((row[ri] || "").match(/^\D{0,3}(\d{1,4})/)?.[1]) || null;
        if (name.length > 3) add({ name, year, rank });
      }
    }
  }
  // 2. Sentences about the big lists.
  for (const withNotes of proseSentences(text)) {
    if (/\{\{\s*cite|\burl\s*=/i.test(withNotes)) continue; // a reference, not the article's text
    const bare = withNotes.replace(/\s*⟦[^⟧]*⟧/g, ""), notes = [...withNotes.matchAll(/⟦([^⟧]*)⟧/g)].map(m => m[1]);
    for (const L of KNOWN_LISTS) {
      // A list named only in a footnote counts when the sentence itself names
      // the publication and gives a place ("…and Pitchfork fourth").
      let s = bare;
      if (!L.re.test(bare)) {
        const note = notes.find(n => L.re.test(n));
        const work = note && note.includes(": ") ? note.split(": ")[0].replace(/^the\s+/i, "").trim() : "";
        if (!work || !bare.toLowerCase().includes(work.toLowerCase()) || !ranksIn(bare).length) continue;
        s = withNotes.replace(/⟦([^⟧]*)⟧/g, (m, n) => (n === note ? `(${n})` : "")).replace(/\s+([.,;:])/g, "$1");
      }
      if (!L.re.test(s) || (L.not && L.not.test(s.replace(L.re, "")) && !/Rolling Stone/i.test(s))) continue;
      // The place said nearest this list's name, before it first ("voted number
      // 228 in Colin Larkin's All Time Top 1000 Albums"): another list's number
      // in the same sentence isn't this one's.
      // A place inside the mention ("Greatest Albums of All Time; … number 63 on
      // NME's") comes first.
      const mm = s.match(L.re), at = mm ? mm.index : 0, end = at + (mm ? mm[0].length : 0);
      const gap = x => (x.at >= at && x.at < end ? -1 : x.at < at ? at - x.at : 4 * (x.at - end));
      const ranks = L.unranked ? [] : ranksIn(s.replace(/\b(?:500|1001|1000|100|200|150|250)\b(?=\s+(?:greatest|best|albums))/gi, m => " ".repeat(m.length)))
        // A place after the name that leads into another list ("… and third in
        // the 2003 edition of Rolling Stone's list") is that list's.
        .filter(x => x.at < end || !KNOWN_LISTS.some(K => K !== L && K.re.test(s.slice(x.at))))
        .sort((p, q) => gap(p) - gap(q)).map(x => x.rank);
      if (L.editions) {
        // Each edition year takes the rank said just after "In 2003, …", else
        // the last rank before it ("ranked 17 …, keeping it in the 2012 list").
        const masked = s.replace(/\b(?:500|100)\b(?=\s+(?:greatest|best|albums))/gi, m => " ".repeat(m.length));
        // A place followed by another numbered list ("number 1 on its "The 50
        // Greatest Pop-Punk Albums" list") belongs to that list.
        const rk = editionRanksIn(masked).filter(x => !/^\S*\s+(?:on|in)\s+(?:its|their|the)\s+(?:\d{4}\s+)?["“']?(?:the\s+)?\d{1,4}\s+(?!greatest albums of all time)(?:greatest|best|top|most|essential|great)\b/i.test(masked.slice(x.at))
          // "number 6 by PopMatters in "The 50 Best Post-Punk Albums Ever"": a quoted numbered list just after.
          && !/^[^"“.;]{0,40}["“](?:the\s+)?\d{1,4}\s+(?:greatest|best|top|most|essential|great)\b(?!\s+albums of all time)/i.test(masked.slice(x.at)));
        const allYears = yearsIn(s), yrs = allYears.filter(x => (L.editions.includes(x.year === 2023 && albumYear <= 2020 ? 2020 : x.year) || (x.year === 2023 && albumYear > 2020)));
        // Each year prefers a rank no other year has taken ("number 5 in 2020;
        // the 2012 version had it at number 14"), but shares one when there's
        // only one ("number 2 in 2003, 2012 and 2020").
        const found = new Map(), used = new Set();
        let prevYear = null, prevEnd = 0;
        for (const y of yrs) {
          const year = y.year === 2023 && albumYear <= 2020 ? 2020 : y.year;
          if (found.has(year)) continue;
          // Any other year said before this one (1987, "1967–87") belongs to
          // another list, so a place before it isn't this edition's.
          const from = Math.max(prevEnd, ...allYears.filter(z => z.at < y.at && !yrs.includes(z)).map(z => z.at + 4));
          const between = s.slice(prevEnd, y.at), inBetween = rk.filter(x => !used.has(x) && x.at >= from && x.at < y.at);
          let rank;
          if (prevYear != null && found.get(prevYear) != null && !inBetween.length &&
              (/^\s*(?:,\s*(?:and\s+)?|and\s+)$/i.test(between) || /\b(?:retain|maintain|kept|keep|same (?:position|place|spot|ranking))/i.test(between))) {
            // "the 2003 and 2012 editions", "a ranking it retained in … 2012".
            rank = found.get(prevYear);
          } else {
            // "in 2012, ranked it number 23": a year that opens its clause takes
            // the place said just after it, unless that place leads into the
            // next year ("…, number 26 in a 2012 revised list").
            const nextAt = (yrs.find(z => z.at > y.at) || { at: Infinity }).at;
            const after = rk.find(x => !used.has(x) && x.at > y.at && x.at < y.at + 70 && x.at < nextAt);
            const opens = /\bin\s+$/i.test(s.slice(Math.max(0, y.at - 4), y.at)) && s[y.at + 4] === ",";
            const leadsOn = after && nextAt - after.at < 20;
            // Otherwise the nearest place said since the last year ("No. 18 in
            // the 2020 revision"), else the next one after.
            const r = (opens && after && !leadsOn ? after : null) || inBetween.pop() || rk.find(x => !used.has(x) && x.at > y.at) || null;
            if (r) used.add(r);
            rank = r?.rank || null;
          }
          found.set(year, rank);
          prevYear = year; prevEnd = y.at + 4;
        }
        // No edition year named at all: the place said nearest the list's name
        // (not "number 73 in Larkin's list" earlier in the sentence), filed
        // under its first edition (below). It only counts if the article dates no placing.
        const undated = !yrs.length;
        // An undated placing is filed under the first edition the album could be on
        // (2003 for older albums, 2020 for Back to Black or Lemonade).
        const firstEdition = L.editions.find(y => y >= albumYear) || (albumYear > 2020 ? 2023 : L.editions[L.editions.length - 1]);
        if (rk.length && undated) {
          const at = s.search(L.re);
          found.set(firstEdition, [...rk].sort((p, q) => Math.abs(p.at - at) - Math.abs(q.at - at))[0].rank);
        }
        if (!found.size) found.set(firstEdition, null);
        for (const [year, rank] of found) add({ name: L.name, year, rank, size: L.size, ...(undated ? { undated: true } : {}) });
      } else if (L.decade) {
        const d = s.match(/albums of the ((?:19|20)?(\d)0s)/i);
        const decade = d ? (d[1].length === 5 ? Number(d[1].slice(0, 4)) : (Number(d[2]) >= 5 ? 1900 : 2000) + Number(d[2]) * 10) : Math.floor(albumYear / 10) * 10;
        // The year the article gives, else the decade list's real (first) edition.
        // Each edition the article names (1999 and 2003 for the 1990s), else the first one.
        const eds = PITCHFORK_DECADE_EDITIONS[decade];
        const said = [...new Set(yearsIn(s).map(x => x.year).filter(y => eds ? eds.includes(y) : y >= decade + 9))];
        (said.length ? said : [latestDecadeListYear(decade)]).forEach((year, i) =>
          add({ name: L.name.replace("the decade", `the ${decade}s`), year, rank: ranks[i] || ranks[0] || null, size: L.size, span: 10 }));
      } else {
        // The year said nearest the list's name ("In the 1994 edition of …").
        const near = yearsIn(s).filter(x => (L.years ? L.years.includes(x.year) : x.year >= L.year - 1)).sort((p, q) => Math.abs(p.at - at) - Math.abs(q.at - at));
        const year = near.length ? near[0].year : L.year;
        add({ name: L.name, year, rank: L.unranked ? null : ranks[0] || null, size: L.size });
      }
    }
  }
  // Known lists get one name however they're written ("Rolling Stone: The 500
  // Greatest Albums of All Time" in a table = the prose mention); one entry per
  // list and year, keeping the best rank.
  for (const e of out) {
    const L = KNOWN_LISTS.find(L => L.re.test(e.name) && !(L.not && L.not.test(e.name.replace(L.re, "")) && !/Rolling Stone/i.test(e.name)));
    // A list with known editions (Rolling Stone 2003/2012/2020) counts only in those years.
    // Rolling Stone's 2023 update counts as its own edition only for albums
    // too new for the 2020 list (SOS, Renaissance); for older ones it repeats 2020.
    if (L && L.editions && e.year && !L.editions.includes(e.year) && !(e.year === 2023 && albumYear > 2020)) continue;
    if (L) { e.major = true; e.size = L.size; if (L.group) e.group = L.group; if (!L.decade) e.name = L.name; else e.span = e.span || 10; }
    // One decade's Pitchfork lists ("…of the 1990s" 1999/2003/2022, "…of the Decade So Far" 2014)
    // are editions of one list: averaged, not counted twice.
    if (L && L.decade) {
      const d = e.name.match(/(?:\b(19|20)|['’]|\b)(\d)0s\b/);
      const decade = d ? (d[1] ? Number(d[1] + d[2]) * 10 : (Number(d[2]) >= 5 ? 1900 : 2000) + Number(d[2]) * 10) : e.year ? Math.floor((e.year - 1) / 10) * 10 : null;
      if (decade) e.group = `Pitchfork ${decade}s`;
      // A year before the list's first edition is the album's own (1989 for a
      // 1980s album): the first edition. A list not out yet doesn't count.
      const eds = PITCHFORK_DECADE_EDITIONS[decade];
      if (eds && e.year && !eds.includes(e.year) && !/so far/i.test(e.name)) e.year = [...eds].reverse().find(y => y <= e.year) || eds[0];
      if (!e.year || e.year > new Date().getFullYear()) e.drop = true;
    }
  }
  const dated = new Set(out.filter(e => !e.undated).map(e => e.name));
  const best = new Map();
  for (const e of out.filter(e => !e.drop && (!e.undated || !dated.has(e.name)))) {
    delete e.undated;
    const key = `${(e.group && e.group.startsWith("Pitchfork") ? e.group : e.name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${e.year}`;
    const was = best.get(key);
    if (!was || (e.rank && (!was.rank || e.rank < was.rank))) best.set(key, e);
  }
  return [...best.values()];
}

// How many years of music a list covers, from its name.
function listSpan(e) {
  if (e.span) return e.span;
  const n = e.name.toLowerCase();
  if (/\b(19|20)?\d0s\b|decade|fifties|sixties|seventies|eighties|nineties|noughties|aughts|two.?thousands/.test(n)) return 10;
  const past = n.match(/(?:past|last) (\d+) years/); if (past) return Number(past[1]);
  const since = n.match(/since ((?:19|20)\d\d)/); if (since) return Math.max(1, e.year - Number(since[1]));
  if (/of (?:the year|(?:19|20)\d\d\b)|year.?end|best albums of (19|20)\d\d/.test(n)) return 1;
  return Math.max(10, e.year - 1950); // all-time
}
const listSize = e => e.size || Number((e.name.match(/\b(\d{2,4})\b(?!\s*(?:–|-)\s*\d)/) || [])[1]) || 100;

// Points for one list: (1 + rank per year) ^ -LIST_STEEPNESS, where rank per year
// is the rank divided by the years the list covers (unranked = the middle).
// 0.75 makes a Rolling Stone #1 worth about 4.5 times a #450. Chosen by testing how
// well the other lists predict Acclaimed Music's rankings: 0.75–1 fitted best
// (0.5 to 1.25 all within noise), and 0.75 is the smaller step from the old 0.5.
const LIST_STEEPNESS = 0.75;
// Every list counts in full whenever it was published: hindsight comes from the
// album's age instead (Longevity's weight fades in from RAMP_START to RAMP_END years).
// "all": every list the article names (accolades tables too); "major": only the
// big lists in KNOWN_LISTS, which every album's article is equally likely to mention.
const LIST_SCOPE = process.env.LIST_SCOPE || "major";
function listEntryPoints(e, albumYear) {
  if (!e.year || e.year < albumYear) return 0;
  const size = listSize(e), rank = e.rank && e.rank <= Math.max(size, 1001) ? e.rank : size / 2;
  // weight: a hand-typed list can count for less (one critic's list: 0.25).
  return (e.weight ?? 1) * Math.pow(1 + rank / listSpan(e), -LIST_STEEPNESS);
}
// All best-of lists together on a 0–1 curve that flattens out. Only best-of
// lists count: Halls of Fame and the Recording Registry are shown, not scored.
// Each list counts once: several editions of one list (Rolling Stone's 2003,
// 2012 and 2020) are averaged into one entry, so no magazine counts triple.
const listLongevity = a => {
  const byList = new Map();
  for (const e of (a.listEntries || []).filter(e => LIST_SCOPE === "all" || e.major)) {
    const k = (e.group || e.name).toLowerCase();
    byList.set(k, [...(byList.get(k) || []), listEntryPoints(e, a.year)]);
  }
  const points = [...byList.values()].reduce((t, xs) => t + xs.reduce((u, x) => u + x, 0) / xs.length, 0);
  return 1 - Math.exp(-points / 1.5);
};

// ---------- 4c. Wikipedia: chart peaks and sales certifications ----------
// Album articles have a "Charts" section ({{Album chart|Billboard200|1}} or a
// plain table row "US Billboard 200 | 1") and a "Certifications" table
// ({{Certification Table Entry|region=United States|award=Platinum|number=4}}).
// Only the big markets count, so an article that lists 30 countries doesn't
// beat one that lists the US and UK.

// Each market counts by the size of its recorded-music market (rough shares of
// world revenue, IFPI), square-rooted so the US doesn't drown out the rest:
// US ≈39%, Japan ≈9.5%, UK ≈7.5%, Germany ≈6.5%, France ≈3.6%, Canada ≈2.4%,
// Australia ≈2%, Netherlands ≈1%.
const MARKET_SHARE = { US: 39, Japan: 9.5, UK: 7.5, Germany: 6.5, France: 3.6, Canada: 2.4, Australia: 2, Netherlands: 1 };
const MARKETS = Object.fromEntries(Object.entries(MARKET_SHARE).map(([k, v]) => [k, Math.round(Math.sqrt(v) * 10) / 10]));
const NOT_MAIN_CHART = /single|hot 100|songs|r ?& ?b|randb|soul|country|jazz|catalog|independent|indie|heatseeker|latin|rock|rap|hip.?hop|dance|vinyl|digital|download|stream|compilation|year|christian|gospel|soundtrack|holiday|tastemaker|alternative|americana|folk|blues|classical|new ?age|reggae|world|comedy|cast|kids|physical|budget|mid.?price|regional|club|tropical|electronic|metal/i;
function marketOf(label) {
  const s = label.toLowerCase();
  if (NOT_MAIN_CHART.test(s)) return null;
  if (/japan|oricon/.test(s)) return "Japan";
  if (/canad|\brpm\b/.test(s)) return "Canada";
  if (/austral|kent music|\baria\b|go-set/.test(s)) return "Australia";
  if (/german|media control|\bgfk\b|offizielle/.test(s)) return "Germany";
  if (/france|french|\bsnep\b/.test(s)) return "France";
  if (/dutch|netherlands|mega ?album/.test(s)) return "Netherlands";
  if (/^uk\d?\b|\buk albums|official albums chart|united kingdom|record retailer|melody maker|\buk\b/.test(s)) return "UK";
  if (/billboard ?200|top ?lps|top pop albums|billboard (pop )?albums|cash ?box|^us\b|\bus billboard|united states/.test(s)) return "US";
  return null;
}

// Splits wikitext into [heading, body] sections, keeping the heading path
// ("Charts > Weekly charts") so year-end tables can be skipped.
function sections(text) {
  const out = [], path = [];
  const re = /^(={2,5})\s*(.+?)\s*\1\s*$/gm;
  let last = 0, m, current = "";
  while ((m = re.exec(text))) {
    out.push([current, text.slice(last, m.index)]);
    const level = m[1].length - 2;
    path.length = level;
    path[level] = cleanWiki(m[2]);
    current = path.filter(Boolean).join(" > ");
    last = re.lastIndex;
  }
  out.push([current, text.slice(last)]);
  return out;
}

const peakNumber = raw => {
  const s = cleanWiki(String(raw).replace(/\{\{[^{}]*\}\}/g, "")).replace(/^[^|]*=\s*"[^"]*"\s*\|/, "").trim();
  const m = s.match(/^(\d{1,3})(?![\d,.])/); // not "1,000,000" from a sales table
  const n = m && Number(m[1]);
  return n >= 1 && n <= 200 ? n : null;
};

function chartsFromWikitext(text) {
  const peaks = {};
  const add = (label, peak) => {
    const market = marketOf(label);
    if (market && peak && (!peaks[market] || peak < peaks[market])) peaks[market] = peak;
  };
  for (let [heading, body] of sections(text)) {
    // Skip year-end, single and certification tables. Only the last heading
    // counts, so "Charts and certifications > Weekly charts" is read.
    const last = heading.split(" > ").pop();
    if (!/chart|peak|commercial performance/i.test(heading) || /year|decade|all.?time|single|song/i.test(last)
      || /^(certifications?|sales|sales and certifications|certifications and sales)$/i.test(last)) continue;
    body = body.split(/\{\{\s*certification table top|\n[^\n]*'{0,3}certifications?'{0,3}\s*\n/i)[0]; // a shared section: stop where certifications start
    for (const t of templates(body, "album ?chart")) {
      const p = templateParams(t);
      add(p["1"] || "", peakNumber(p["2"] || ""));
    }
    // Plain table rows: a label cell, then the peak.
    const plain = body.replace(/\{\{\s*album ?chart[\s\S]*?\}\}/gi, "");
    for (const row of plain.split(/\n\|-[^\n]*/)) {
      const cells = row.split(/\n[|!]|\|\||!!/).map(c => c.trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const label = cleanWiki(cells[0].replace(/^[^|\[{]*=\s*"[^"]*"\s*\|/, "").replace(/\{\{[^{}]*\}\}/g, " "));
      if (!/[a-z]/i.test(label)) continue;
      const peak = cells.slice(1).map(peakNumber).find(n => n != null);
      add(label, peak);
    }
  }
  return peaks;
}

// Year-end charts: where the album finished in a whole year's chart, which
// rewards staying power rather than one big week. Tables carry their year in
// a "Chart (1991)" header, and one section often covers several years.
// Returns { market: { year: position } }.
function yearEndFromWikitext(text) {
  const out = {};
  for (const [heading, body] of sections(text)) {
    if (!/year.?end|end.of.(the.)?year|annual/i.test(heading) || /decade|all.?time|single|song/i.test(heading)) continue;
    let year = null;
    for (const row of body.replace(/\{\{\s*album ?chart[\s\S]*?\}\}/gi, "").split(/\n\|-[^\n]*|\n\{\|[^\n]*/)) {
      const y = row.match(/chart\s*\((?:\[\[[^\]|]*\|)?((?:19|20)\d\d)/i);
      if (y) { year = Number(y[1]); continue; }
      if (!year) continue;
      const cells = row.split(/\n[|!]|\|\||!!/).map(c => c.trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const label = cleanWiki(cells[0].replace(/^[^|\[{]*=\s*"[^"]*"\s*\|/, "").replace(/\{\{[^{}]*\}\}/g, " ")).replace(/year.?end/ig, " ");
      const market = /[a-z]/i.test(label) && marketOf(label);
      const pos = market && cells.slice(1).map(peakNumber).find(n => n != null);
      if (!pos) continue;
      out[market] = out[market] || {};
      if (!out[market][year] || pos < out[market][year]) out[market][year] = pos;
    }
  }
  return out;
}

// Rough units per certification level (album, platinum), by country.
const PLATINUM_UNITS = [
  [/united states|^us$|usa/, 1e6], [/united kingdom|^uk$|britain/, 3e5], [/canada/, 8e4], [/australia/, 7e4],
  [/germany/, 2e5], [/france/, 1e5], [/japan/, 2.5e5], [/netherlands/, 4e4], [/italy/, 5e4], [/spain/, 4e4],
  [/mexico/, 6e4], [/brazil/, 4e4], [/argentina/, 4e4], [/sweden|norway|denmark|finland|belgium|switzerland|austria|poland|portugal/, 2e4],
  [/new zealand|ireland/, 1.5e4],
];
function certUnitsFromWikitext(text) {
  const best = {};
  for (const t of templates(text, "certification table entry")) {
    const p = templateParams(t);
    if (p.type && !/album/i.test(cleanWiki(p.type))) continue;
    const region = cleanWiki(p.region || "").toLowerCase();
    if (!region || /world|europe|ifpi/.test(region)) continue;
    const plat = (PLATINUM_UNITS.find(([re]) => re.test(region)) || [null, 3e4])[1];
    const award = cleanWiki(p.award || "").toLowerCase();
    const level = /diamond/.test(award) ? (/united states|united kingdom|canada/.test(region) ? 10 : 5)
      : /platinum/.test(award) ? 1 : /gold/.test(award) ? 0.5 : /silver/.test(award) ? 0.2 : /million/.test(award) ? 1 : 0;
    const number = Number(cleanWiki(p.number || "1").replace(/[^\d.]/g, "")) || 1;
    const units = plat * level * number;
    if (units > (best[region] || 0)) best[region] = units;
  }
  return Math.round(Object.values(best).reduce((t, x) => t + x, 0));
}

async function addWikipediaAcclaim(list) {
  const byTitle = new Map();
  for (const a of list) {
    if (!a.wikipedia) continue;
    const title = decodeURIComponent(a.wikipedia.split("/wiki/")[1] || "").replace(/_/g, " ");
    if (title) byTitle.set(title, a);
  }
  const titles = [...byTitle.keys()];
  let withReviews = 0, withLists = 0, withCharts = 0, withCerts = 0;
  for (let i = 0; i < titles.length; i += 50) {
    const chunk = titles.slice(i, i + 50);
    const res = await request("https://en.wikipedia.org/w/api.php?" + new URLSearchParams({
      action: "query", prop: "revisions", rvprop: "content", rvslots: "main", redirects: "1",
      format: "json", formatversion: "2", titles: chunk.join("|"),
    }), { headers: {} }, "Wikipedia");
    const q = (await res.json()).query || {};
    // Map redirected/normalised titles back to the ones we asked for.
    const back = new Map(chunk.map(t => [t, t]));
    for (const n of q.normalized || []) back.set(n.to, back.get(n.from) || n.from);
    for (const r of q.redirects || []) back.set(r.to, back.get(r.from) || r.from);
    for (const page of q.pages || []) {
      const a = byTitle.get(back.get(page.title) || page.title);
      const text = page.revisions?.[0]?.slots?.main?.content;
      if (!a || !text) continue;
      const reviews = reviewsFromWikitext(text);
      if (reviews.length) { withReviews++; addReviews(a, reviews); }
      const peaks = chartsFromWikitext(text);
      if (Object.keys(peaks).length) { withCharts++; a.charts = peaks; }
      const yearEnd = yearEndFromWikitext(text);
      if (Object.keys(yearEnd).length) a.yearEnd = yearEnd;
      const certUnits = certUnitsFromWikitext(text);
      if (certUnits) { withCerts++; a.certUnits = certUnits; }
      const listEntries = listsFromWikitext(text, a.year);
      if (listEntries.length) a.listEntries = listEntries;
      const honors = honorsFromWikitext(text);
      if (honors.length) withLists++;
      a.honors = a.honors || [];
      for (const h of honors) if (!a.honors.some(x => x.kind === h.kind && x.label.toLowerCase() === h.label.toLowerCase())) a.honors.push(h);
    }
    await sleep(200);
    if ((i / 50) % 100 === 99) console.error(`…Wikipedia: ${i + 50} of ${titles.length} articles`);
  }
  console.error(`Wikipedia: ${titles.length} articles read, ${withReviews} with review scores, ${withLists} naming best-of lists or honours, ` +
    `${withCharts} with chart peaks, ${withCerts} with certifications`);
}

// ---------- 5. Score ----------

const round1 = x => Math.round(x * 10) / 10;

// Best-of lists, Hall of Fame and Registry entries: shown and used for ordering stats, not scored.
const LIST_POINTS = { registry: 10, "hall-of-fame": 7, list: 4 };
const listPoints = a => (a.honors || []).reduce((t, h) => t + (LIST_POINTS[h.kind] || 0), 0);

// Award points for the tiebreaker: every award counts (won 3, a major one
// like Album of the Year or the Mercury 5, nominated 1). They add nothing to the score.
const awardPoints = a => (a.honors || []).reduce((t, h) =>
  t + (h.kind === "award" ? (MAJOR_AWARD.test(h.label) ? 5 : 3) : h.kind === "nomination" ? 1 : 0), 0);

// Chart success: each big market's peak counts 1/sqrt(peak) (#1 = 1, #4 = 0.5,
// #25 = 0.2), weighted by market size (MARKETS).
const popularity = a => Object.entries(a.charts || {}).reduce((t, [m, peak]) => t + (MARKETS[m] || 0) / Math.sqrt(peak), 0);

// Long-term sales: certified units from Wikipedia, else Wikidata's figures.
const salesUnits = a => Math.max(a.certUnits || 0, a.sales || 0,
  (a.honors || []).filter(h => h.kind === "certification").reduce((t, h) => t + certPoints(h.label) * 1e5, 0));

// Critic score pulled toward 7.5 when based on few reviews, so one 10/10
// doesn't beat twenty 9/10s. Albums with no reviews get 7.5: unknown, not bad.
// An album needs MIN_REVIEWS reviews for a critic score; with fewer it counts as average.
const MIN_REVIEWS = 3;
// A genre gets its own list for a year only with at least this many albums.
const MIN_GENRE_LIST = 10;

// Rank (1 = best) of each album for one signal within the year; ties share a rank.
function rankBy(list, name, valueOf) {
  const have = list.filter(a => valueOf(a) != null).sort((x, y) => valueOf(y) - valueOf(x));
  have.forEach((a, i) => {
    a._rank[name] = i > 0 && valueOf(have[i - 1]) === valueOf(a) ? have[i - 1]._rank[name] : i + 1;
  });
}

const clip = x => Math.max(0, Math.min(1, x));

// Percentile (0–1) of a value among the reference albums; ties share the
// middle. Albums with nothing (0) for a dimension get 0.
function percentile(refValues) {
  const sorted = [...refValues].sort((a, b) => a - b), n = sorted.length;
  const lower = v => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return lo; };
  const upper = v => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= v) lo = m + 1; else hi = m; } return lo; };
  return (v, zeroIsNothing = true) => {
    if (!n || (zeroIsNothing && !(v > 0))) return 0;
    const less = lower(v), equal = upper(v) - less;
    return clip((less + equal / 2 + 0.5) / n);
  };
}

const listenbrainz = a => a.listeners || 0;

// Hearts from the site's own listeners: { "<album id>": [5, 4.5, …] }. Until
// accounts exist the file is filled by hand from logs people send in.
const heartsFile = path.join(__dirname, "..", "sources", "community", "hearts.json");
const HEARTS = fs.existsSync(heartsFile) ? JSON.parse(fs.readFileSync(heartsFile, "utf8")) : {};
const heartsOf = a => (HEARTS[a.id] || []).filter(x => typeof x === "number" && x >= 0.5 && x <= 5);
// 0–1: hearts out of 5, softened: every album counts as if it already had
// HEART_PRIOR ratings of 2.5 hearts (50/100) besides the real ones, so a few
// fans can't carry an album; the real hearts take over as more people rate it.
const HEART_PRIOR = 5;
const heartsAvg = a => { const xs = heartsOf(a); return xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : null; };
const iLoveMusic = a => { const xs = heartsOf(a); return xs.length ? (xs.reduce((t, x) => t + x, 0) / 5 + HEART_PRIOR * 0.5) / (xs.length + HEART_PRIOR) : null; };

// ---------- One score for every chart ----------
// Year charts and the all-time chart rank albums with the same score, measured
// against the same pool (every album 10+ years old with 5+ reviews), so two
// albums are in the same order on every page and a thin year gives no lift.
// Lists 40, critics 30, chart peaks 15, certified sales 5, I ♥ Music 10.
// Albums under 10 years old have no lists yet: critics 45, chart peaks 30,
// sales 15, I ♥ Music 10. No certifications found: chart peaks take sales' share.
const ALL_TIME = { n: 100, minAge: 10, minReviews: 5, weights: { lists: 0.40, critics: 0.30, charts: 0.15, sales: 0.05, iLoveMusic: 0.10 } };
const YOUNG_WEIGHTS = { lists: 0, critics: 0.45, charts: 0.30, sales: 0.15, iLoveMusic: 0.10 };
// Longevity fades in with age: YOUNG_WEIGHTS up to RAMP_START years old, ALL_TIME
// weights from RAMP_END, every weight moving evenly in between (10 years: lists 20%).
const RAMP_START = 5, RAMP_END = 15;
const listShare = year => Math.max(0, Math.min(1, (LAST_YEAR - year - RAMP_START) / (RAMP_END - RAMP_START)));
const weightsFor = year => { const t = listShare(year);
  return Object.fromEntries(Object.keys(ALL_TIME.weights).map(k => [k, (1 - t) * YOUNG_WEIGHTS[k] + t * ALL_TIME.weights[k]])); };
// Critics: the album's own average (no pull toward a typical score), as a percentile below.
// Few reviews make critics count for less instead (CRITIC_FULL_AT): see scoreAlbum.
const CRITIC_FULL_AT = 8;
// Critics as a percentile: the share of albums with CRITIC_FULL_AT+ reviews whose
// average is below this album's (8.2/10 ≈ 78), like chart peaks and sales.
let pCritics = () => 0;
const criticPart = a => (a.criticCount ? pCritics(a.critics) : 0);
const criticTrust = a => Math.min(1, (a.criticCount || 0) / CRITIC_FULL_AT);
let pChart = () => 0, pSales = () => 0, pLists = () => 0, TYPICAL_CRITICS = 0.5;
function setScorePool(albums) {
  const pool = albums.filter(a => LAST_YEAR - a.year >= ALL_TIME.minAge && (a.criticCount || 0) >= ALL_TIME.minReviews);
  pChart = percentile(pool.map(popularity));
  pSales = percentile(pool.map(salesUnits));
  // Longevity as a percentile among albums on at least one best-of list (most
  // albums are on none, so against everyone one list would already read ~97).
  // An album on no list stays at 0.
  pLists = percentile(pool.map(listLongevity).filter(v => v > 0));
  // The middle critic score of albums with a full set of reviews.
  pCritics = percentile(albums.filter(a => (a.criticCount || 0) >= CRITIC_FULL_AT).map(a => a.critics));
  const full = albums.filter(a => (a.criticCount || 0) >= CRITIC_FULL_AT).map(criticPart).sort((x, y) => x - y);
  if (full.length) TYPICAL_CRITICS = full[full.length >> 1];
  return pool.length;
}
function scoreAlbum(a, year) {
  const t = listShare(year), w = weightsFor(year);
  if (!salesUnits(a)) { w.charts += w.sales; w.sales = 0; }
  // Fewer than CRITIC_FULL_AT reviews: critics count for less (4 reviews = half).
  // The share Longevity has reached (t) goes to lists, chart peaks and sales in
  // proportion; the rest counts as a typical critic score (TYPICAL_CRITICS), so a
  // young hit isn't handed the difference.
  const trust = criticTrust(a), spare = w.critics * (1 - trust) * t;
  const keep = trust + (1 - trust) * (1 - t);
  const critics = keep ? (trust * criticPart(a) + (1 - trust) * (1 - t) * TYPICAL_CRITICS) / keep : 0;
  if (spare) {
    w.critics -= spare;
    const others = ["lists", "charts", "sales"].filter(k => w[k] > 0), total = others.reduce((x, k) => x + w[k], 0);
    for (const k of others) w[k] += spare * w[k] / total;
  }
  const vals = { lists: t ? pLists(listLongevity(a)) : 0, critics, charts: pChart(popularity(a)), sales: pSales(salesUnits(a)), iLoveMusic: iLoveMusic(a) ?? 0.5 };
  // Shown on the album page: only what's known (no Longevity bar up to RAMP_START
  // years old, no critics bar when none are counted, no hearts bar until someone
  // gives hearts). Popularity is chart peaks and sales as the score weighs them.
  a.parts = {
    ...(t ? { lists: vals.lists } : {}),
    ...(w.critics ? { critics: vals.critics } : {}),
    charts: vals.charts,
    ...(salesUnits(a) ? { sales: vals.sales } : {}),
    popularity: (w.charts * vals.charts + w.sales * vals.sales) / (w.charts + w.sales),
    ...(iLoveMusic(a) != null ? { iLoveMusic: vals.iLoveMusic } : {}),
  };
  a.score = round1(100 * Object.entries(w).reduce((x, [k, v]) => x + v * vals[k], 0));
}

// The all-time chart: the top 100 of every album 10+ years old with 5+ reviews
// that's in a year's chart, by the same score.
function allTimeChart(yearFiles, byYear) {
  const pool = [];
  for (const [year, file] of Object.entries(yearFiles)) {
    if (LAST_YEAR - Number(year) < ALL_TIME.minAge) continue;
    for (const a of byYear.get(Number(year)) || []) if (file.albums[a.id] && (a.criticCount || 0) >= ALL_TIME.minReviews) pool.push(a);
  }
  const top = byScore(pool).slice(0, ALL_TIME.n).map(a => ({ a, score: a.score, parts: a.parts }));
  return { pool: pool.length, top };
}

function scoreYear(list, year) {
  for (const a of list) a._rank = {};
  rankBy(list, "popularity", a => popularity(a) || null);
  rankBy(list, "critics", a => (a.criticCount >= MIN_REVIEWS ? a.critics : null));
  rankBy(list, "lists", a => listPoints(a) || null);
  rankBy(list, "sales", a => salesUnits(a) || null);
  rankBy(list, "listenbrainz", a => listenbrainz(a) || null);
  for (const a of list) scoreAlbum(a, year);
  list.splice(0, list.length, ...byScore(list));
}

// Best score first. Tiebreaker (the same in year charts and all time): an album
// moves above the ones just ahead of it while they score within TIEBREAK of it
// and have fewer award points.
function byScore(list) {
  const sorted = list.slice().sort((x, y) => y.score - x.score || popularity(y) - popularity(x) || (y.listeners || 0) - (x.listeners || 0));
  const out = [];
  for (const a of sorted) {
    let k = out.length;
    while (k > 0 && out[k - 1].score - TIEBREAK <= a.score && awardPoints(out[k - 1]) < awardPoints(a)) k--;
    out.splice(k, 0, a);
  }
  return out;
}

function publicAlbum(a) {
  const m = {};
  if (a.charts && Object.keys(a.charts).length) m.charts = { peaks: a.charts, rank: a._rank.popularity };
  if (a.criticCount) m.critics = { value: round1(a.critics), count: a.criticCount, rank: a._rank.critics };
  if (a._rank.lists) m.lists = { value: listPoints(a), rank: a._rank.lists };
  if (salesUnits(a)) m.sales = { value: salesUnits(a), rank: a._rank.sales };
  if (heartsOf(a).length) m.iLoveMusic = { hearts: round1(heartsAvg(a)), count: heartsOf(a).length };
  if (listenbrainz(a)) m.listenbrainz = { listeners: listenbrainz(a), rank: a._rank.listenbrainz };
  if (a.yearEnd) m.charts = { ...(m.charts || {}), yearEnd: a.yearEnd };
  m.parts = Object.fromEntries(Object.entries(a.parts).map(([k, v]) => [k, Math.round(v * 1000) / 10]));  // 0–100, 1 dp
  const order = { registry: 0, "hall-of-fame": 1, award: 2, list: 3, nomination: 4, certification: 5 };
  return {
    id: a.id, title: a.title, artist: a.artist, artistId: a.artistId, date: a.date,
    genres: a.genres, broad: a.broad, score: a.score,
    wikipedia: a.wikipedia || null,
    honors: withListRanks(a).sort((x, y) => order[x.kind] - order[y.kind]),
    metrics: m,
  };
}

// The album's best-of list honours, with the places it reached on the main
// lists: { label, kind: "list", ranks: [{ year, rank }] } (newest first; no
// ranks for unranked lists such as 1001 Albums).
const LIST_KEY = /rolling stone|nme|1001|time|apple|pitchfork/i;
const listKey = s => (String(s).match(LIST_KEY)?.[0] || String(s)).toLowerCase();
function withListRanks(a) {
  const groups = new Map();
  for (const e of a.listEntries || []) {
    if (!e.major) continue;
    const g = groups.get(e.name) || { label: e.name, kind: "list", ranks: [] };
    if (e.rank && !g.ranks.some(r => r.year === e.year)) g.ranks.push({ year: e.year, rank: e.rank });
    groups.set(e.name, g);
  }
  for (const g of groups.values()) g.ranks.sort((x, y) => y.year - x.year);
  const keys = new Set([...groups.values()].map(g => listKey(g.label)));
  const kept = (a.honors || []).filter(x => x.kind !== "list" || !keys.has(listKey(x.label)));
  return [...kept, ...[...groups.values()].map(g => g.ranks.length ? g : { label: g.label, kind: "list" })];
}

// Critics' scores kept by hand (sources/critics/*.json: { by, shown, scores: [{ id, score }] }),
// added as one review each. A critic who scores on a different scale (The Needle
// Drop averages 6.3/10 where the other critics give the same albums 7.7) is
// rescaled first: mean and spread matched to the other critics on the albums they
// share with 3+ other reviews, so a harsh critic doesn't drag down only the albums
// they happened to review. Reviewers' names never reach the site (only averages).
function addFixedReviews(byYear) {
  const dir = path.join(root, "sources", "critics");
  if (!fs.existsSync(dir)) return;
  const byId = new Map([...byYear.values()].flat().map(a => [a.id, a]));
  const mean = v => v.reduce((t, x) => t + x, 0) / v.length;
  const sd = v => { const m = mean(v); return Math.sqrt(mean(v.map(x => (x - m) ** 2))); };
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const C = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const key = reviewerKey(C.by);
    const pairs = C.scores.map(s => [s, byId.get(s.id)]).filter(([, a]) => a && !(a.reviews || []).some(x => reviewerKey(x.by) === key));
    const shared = pairs.filter(([, a]) => (a.criticCount || 0) >= 3);
    const mine = shared.map(([s]) => s.score), theirs = shared.map(([, a]) => a.critics);
    const fit = shared.length >= 30 && sd(mine) > 0 ? { a: mean(theirs), b: sd(theirs) / sd(mine), m: mean(mine) } : { a: 0, b: 1, m: 0 };
    for (const [s, a] of pairs) addReviews(a, [{ by: C.by, score: Math.max(0, Math.min(10, fit.a + (s.score - fit.m) * fit.b)) }]);
  }
}

// Lists typed in by hand (sources/lists/*.json: { name, year, size, group?, span?, weight?, albums:
// [{ rank, id }] }), added to each album's best-of lists like any other.
function addFixedLists(byYear) {
  const dir = path.join(root, "sources", "lists");
  if (!fs.existsSync(dir)) return;
  const byId = new Map([...byYear.values()].flat().map(a => [a.id, a]));
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const L = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const { rank, id } of L.albums) {
      const a = byId.get(id);
      if (!a) continue;
      a.listEntries = (a.listEntries || []).filter(e => e.name !== L.name);
      a.listEntries.push({ name: L.name, year: L.year, rank, size: L.size, major: true, ...(L.group ? { group: L.group } : {}), ...(L.span ? { span: L.span } : {}), ...(L.weight ? { weight: L.weight } : {}) });
    }
  }
}

// Top n of a ranked list, with at most a few albums per artist.
function pick(list, n) {
  const cap = artistCapFor(n), perArtist = new Map(), out = [];
  for (const a of list) {
    const key = a.artistId || a.artist;
    if ((perArtist.get(key) || 0) >= cap) continue;
    perArtist.set(key, (perArtist.get(key) || 0) + 1);
    out.push(a);
    if (out.length === n) break;
  }
  // An album with fewer than MIN_REVIEWS reviews can't be a chart's #1: the best
  // album with enough reviews goes first.
  if (out.length && (out[0].criticCount || 0) < MIN_REVIEWS) {
    const i = out.findIndex(a => (a.criticCount || 0) >= MIN_REVIEWS);
    if (i > 0) out.unshift(...out.splice(i, 1));
  }
  return out;
}

// ---------- main ----------

const mins = t => Math.round((Date.now() - t) / 60000);
const pctOf = (k, n) => (n ? `${Math.round((100 * k) / n)}%` : "–");

function yearReport(year, candidates, top) {
  const count = f => top.filter(f).length;
  const out = [
    `## ${year}`,
    "",
    `${candidates.length} candidates. Of the top ${top.length}: chart peaks ${pctOf(count(a => popularity(a) > 0), top.length)}, ` +
      `critic scores ${pctOf(count(a => a.criticCount), top.length)}, best-of lists ${pctOf(count(a => listPoints(a) > 0), top.length)}, ` +
      `certifications/sales ${pctOf(count(a => salesUnits(a) > 0), top.length)}, awards ${pctOf(count(a => awardPoints(a) > 0), top.length)}, ` +
      `English Wikipedia article ${pctOf(count(a => a.wikipedia), top.length)}. ` +
      `Weights: ${Object.entries(weightsFor(year)).filter(([, w]) => w).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(", ")}; awards break ties within ${TIEBREAK} points.`,
    "",
    "| # | Album | Score | Chart peaks | Critics | Lists | Certified | Awards | Parts (lists/critics/charts/sales) |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  const fmtUnits = u => (u >= 1e6 ? `${round1(u / 1e6)}M` : u ? `${Math.round(u / 1e3)}k` : "");
  top.slice(0, 25).forEach((a, i) => out.push(
    `| ${i + 1} | ${a.artist.replace(/\|/g, "/")} — ${a.title.replace(/\|/g, "/")} | ${a.score} | ` +
    `${Object.entries(a.charts || {}).map(([m, p]) => `${m} ${p}`).join(", ")} | ` +
    `${a.criticCount ? `${round1(a.critics)} (${a.criticCount})` : ""} | ${listPoints(a) || ""} | ${fmtUnits(salesUnits(a))} | ${awardPoints(a) || ""} | ` +
    `${["lists", "critics", "charts", "sales"].map(k => a.parts[k] == null ? "–" : Math.round(a.parts[k] * 100)).join(" / ")} |`));
  out.push("");
  return out.join("\n");
}

// Saves each year's strongest candidates with everything collected about them,
// and returns just those, so a normal build and --from-metrics rank the same pool.
const SAVED_FIELDS = ["id", "title", "artist", "artistId", "year", "date", "genres", "broad", "rating", "votes", "listeners", "plays",
  "wikipedias", "wikipedia", "honors", "sales", "criticCount", "critics", "reviews", "charts", "certUnits", "yearEnd", "listEntries"];

// Each year's strongest candidates: the pool that gets ranked and saved.
function choosePool(byYear) {
  const kept = new Map();
  for (const [year, list] of byYear) {
    const n = topNFor(year);
    const keep = new Set([...list].sort((x, y) => prelim(y) - prelim(x)).slice(0, Math.max(600, 6 * n)));
    for (const g of GENRES) list.filter(a => a.broad.includes(g)).sort((x, y) => prelim(y) - prelim(x)).slice(0, n).forEach(a => keep.add(a));
    kept.set(year, [...keep]);
  }
  return kept;
}

function saveMetrics(pool, meta) {
  if (SAMPLE_YEARS && !REFRESH_WIKIPEDIA) return; // previews of a full build keep the saved metrics as they are
  fs.mkdirSync(metricsDir, { recursive: true });
  for (const [year, list] of pool) {
    const rows = list.map(a => Object.fromEntries(SAVED_FIELDS.filter(k => a[k] != null).map(k => [k, a[k]])));
    fs.writeFileSync(path.join(metricsDir, `${year}.json.gz`), zlib.gzipSync(JSON.stringify({ ...meta, year, albums: rows })));
  }
}

// Wikidata sometimes links an album to the article about a reissue or a
// translated edition, which has none of the original's reviews or lists.
const WIKIPEDIA_FIXES = {
  "Revolver:_Special_Edition": "Revolver_(Beatles_album)",
  "Sgt._Pepper%27s_Lonely_Hearts_Club_Band:_50th_Anniversary_Edition": "Sgt._Pepper%27s_Lonely_Hearts_Club_Band",
  "The_Beatles:_50th_Anniversary_Edition": "The_Beatles_(album)",
  "Born_This_Way_The_Tenth_Anniversary": "Born_This_Way_(album)",
  "Deutsches_Album": "Peter_Gabriel_(1982_album)",
  "Thriller_25": "Thriller_(album)",
  "Bad_25": "Bad_(album)",
};
function fixWikipedia(url) {
  const [base, title] = String(url).split("/wiki/");
  return title && WIKIPEDIA_FIXES[title] ? `${base}/wiki/${WIKIPEDIA_FIXES[title]}` : url;
}

function loadMetrics() {
  const byYear = new Map();
  for (const file of fs.readdirSync(metricsDir).filter(f => f.endsWith(".json.gz")).sort()) {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(metricsDir, file))));
    if (SAMPLE_YEARS && !SAMPLE_YEARS.has(data.year)) continue;
    dumpName = data.dump || dumpName;
    byYear.set(data.year, data.albums.map(a => ({ honors: [], ...a, broad: broadOf(a.genres || []), ...(a.wikipedia ? { wikipedia: fixWikipedia(a.wikipedia) } : {}) }))
      .filter(a => !RERECORDING.test(a.title) && !KNOWN_COMPILATIONS.test(`${a.artist} — ${a.title}`.replace(/'/g, "’").replace(/×/g, "x"))));
  }
  if (!byYear.size) throw new Error("No saved metrics in sources/metrics. Run a normal build first.");
  return byYear;
}

async function collect(started) {
  const input = inputPath ? fs.createReadStream(inputPath) : process.stdin;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    lines++;
    try { consider(JSON.parse(line)); } catch { bad++; }
    if (lines % 500000 === 0) console.error(`…${lines.toLocaleString()} release groups read, ${albums.size.toLocaleString()} candidates`);
  }
  if (!lines) throw new Error("No input lines read. Is the dump path right?");
  if (!albums.size) throw new Error(`Read ${lines} lines but found no usable albums. The dump format may have changed.`);
  console.error(`Dump: ${lines.toLocaleString()} release groups, ${studio.toLocaleString()} studio albums, ${albums.size.toLocaleString()} tagged or rated candidates`);

  await addListeners();
  const withListeners = [...albums.values()].filter(a => a.listeners > 0).length;
  if (withListeners < 100) throw new Error(`Only ${withListeners} albums had ListenBrainz data; not publishing.`);
  console.error(`ListenBrainz: ${withListeners.toLocaleString()} candidates have listeners (${mins(started)} min so far)`);

  const short = shortlist();
  console.error(`Shortlist for Wikidata: ${short.length.toLocaleString()} albums`);
  await addWikidata(short);
  console.error(`Wikidata done (${mins(started)} min so far)`);

  const shortSet = new Set(short);
  const byYear = groupByYear([...albums.values()].filter(a => shortSet.has(a.id) && !a.notStudio));
  const pool = choosePool(byYear);
  await addWikipediaAcclaim([...pool.values()].flat());
  console.error(`Wikipedia done (${mins(started)} min so far)`);
  saveMetrics(pool, { dump: dumpName, collectedAt: new Date().toISOString() });
  const summary = `Dump ${dumpName || "(local file)"}: ${lines.toLocaleString()} release groups, ${studio.toLocaleString()} studio albums, ` +
    `${albums.size.toLocaleString()} tagged or rated candidates, ${withListeners.toLocaleString()} with ListenBrainz listeners, ` +
    `${short.length.toLocaleString()} looked up on Wikidata. Took ${mins(started)} minutes.`;
  return { byYear: pool, summary };
}

// ---------- Our own search and discography files ----------
// So search and artist pages don't depend on MusicBrainz (one request a second
// per visitor, and 503s when it's busy), every album in the saved metrics is
// published from GitHub Pages too (js/api.js localSearch / localArtist):
//   data/search/<key>.json   key = the first 3 letters of a word (2 for a 2-letter word);
//                            artists filed under the words of their name, albums under the words of their title
//                            (a search loads the file of every word, so "radiohead ok computer" still finds it);
//                            { a: [[artistId, name, pop, albums]], r: [[albumId, title, year, artistIndex, pop, credit?]] }
//   data/artists/<xx>.json   xx = the artist id's first 2 characters;
//                            { artistId: [name, [[albumId, title, date, credit?]]] }
// pop is 0–60 (10 × log10 of ListenBrainz listeners), used to order results.
// lookupNorm and LOOKUP_SKIP must match js/api.js.
const LOOKUP_FOLD = { "œ": "oe", "æ": "ae", "ø": "o", "ß": "ss", "ı": "i", "ł": "l", "đ": "d", "þ": "th", "&": " and ", "$": "s" };
const lookupNorm = s => String(s || "").toLowerCase().replace(/[œæøßıłđþ&$]/g, c => LOOKUP_FOLD[c]).normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").replace(/['’`.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const LOOKUP_SKIP = new Set(["the", "and", "of", "a", "an", "in", "to", "on", "for", "de", "la", "le", "el", "les", "los"]);
const lookupKeys = text => [...new Set(lookupNorm(text).split(" ").filter(w => w.length >= 2 && !LOOKUP_SKIP.has(w)).map(w => w.slice(0, 3)))];

function writeLookupFiles(byYear) {
  if (SAMPLE_YEARS) return; // a sample build would publish a partial catalogue
  const albums = [...byYear.values()].flat().filter(a => a.id && a.title && a.artistId);
  const pop = a => Math.min(60, Math.round(10 * Math.log10((a.listeners || 0) + 1)));
  // An artist's name: the credit on most of their albums ("JAY-Z", not "JAY-Z & Kanye West").
  const names = new Map();
  for (const a of albums) {
    const m = names.get(a.artistId) || new Map();
    m.set(a.artist, (m.get(a.artist) || 0) + 1);
    names.set(a.artistId, m);
  }
  const nameOf = id => [...names.get(id)].sort((x, y) => y[1] - x[1])[0][0];
  const artistPop = new Map(), artistCount = new Map();
  for (const a of albums) {
    artistPop.set(a.artistId, Math.max(artistPop.get(a.artistId) || 0, pop(a)));
    artistCount.set(a.artistId, (artistCount.get(a.artistId) || 0) + 1);
  }

  const buckets = new Map();
  const bucket = k => { if (!buckets.has(k)) buckets.set(k, { idx: new Map(), a: [], r: [] }); return buckets.get(k); };
  const artistIn = (b, id) => {
    if (!b.idx.has(id)) { b.idx.set(id, b.a.length); b.a.push([id, nameOf(id), artistPop.get(id), artistCount.get(id)]); }
    return b.idx.get(id);
  };
  for (const id of names.keys()) for (const k of lookupKeys(nameOf(id))) artistIn(bucket(k), id);
  const shards = new Map();
  for (const a of albums.sort((x, y) => pop(y) - pop(x))) {
    const credit = a.artist !== nameOf(a.artistId) ? [a.artist] : [];
    for (const k of lookupKeys(a.title)) {
      const b = bucket(k);
      b.r.push([a.id, a.title, Number(String(a.date || a.year || "").slice(0, 4)) || 0, artistIn(b, a.artistId), pop(a), ...credit]);
    }
    const sk = a.artistId.slice(0, 2);
    if (!shards.has(sk)) shards.set(sk, {});
    const sh = shards.get(sk);
    (sh[a.artistId] ||= [nameOf(a.artistId), []])[1].push([a.id, a.title, a.date || String(a.year || ""), ...credit]);
  }

  // Replace the old files: only .json files in these two folders are removed.
  const write = (dir, files) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".json") && !files.has(f)) fs.unlinkSync(path.join(dir, f));
    for (const [f, data] of files) fs.writeFileSync(path.join(dir, f), JSON.stringify(data));
  };
  write(path.join(root, "data", "search"), new Map([...buckets].map(([k, b]) => [`${k}.json`, { a: b.a, r: b.r }])));
  write(path.join(root, "data", "artists"), new Map([...shards].map(([k, sh]) => [`${k}.json`, sh])));
  console.error(`Lookup files: ${buckets.size} search keys, ${shards.size} artist files, ${albums.length} albums, ${names.size} artists.`);
}

async function main() {
  const started = Date.now();
  let byYear, summary;
  if (REFRESH_WIKIPEDIA) {
    byYear = loadMetrics();
    await addWikipediaAcclaim([...byYear.values()].flat());
    saveMetrics(byYear, { dump: dumpName, collectedAt: new Date().toISOString() });
    summary = `Saved metrics with Wikipedia reviews, lists, chart peaks and certifications re-read, re-ranked (${mins(started)} min).`;
  } else if (FROM_METRICS) {
    byYear = loadMetrics();
    summary = "Re-ranked from saved metrics (sources/metrics).";
  } else {
    ({ byYear, summary } = await collect(started));
  }
  addFixedLists(byYear);
  addFixedReviews(byYear);
  const years = [...byYear.keys()].sort((a, b) => a - b);
  setScorePool(years.flatMap(y => byYear.get(y).filter(a => !/^various artists$/i.test(a.artist) && !/\btribute\b/i.test(a.title))));

  const timeline = { generatedAt: new Date().toISOString(), dump: dumpName, method: "fusion", topN: TOP_N, genres: [], years: {}, pool: {}, albums: {} };
  const genreYears = Object.fromEntries(GENRES.map(g => [g, 0]));
  const yearFiles = {};
  const report = [];

  for (const year of years) {
    // Tribute and various-artists albums sometimes borrow the Wikipedia article
    // of the album they cover, and with it that album's charts and reviews.
    const list = byYear.get(year).filter(a => !/^various artists$/i.test(a.artist) && !/\btribute\b/i.test(a.title));
    scoreYear(list, year);
    const n = topNFor(year);
    const lists = { all: pick(list, n) };
    for (const g of GENRES) {
      const inGenre = pick(list.filter(a => a.broad.includes(g)), n);
      if (inGenre.length >= MIN_GENRE_LIST) { lists[g] = inGenre; genreYears[g]++; }
    }
    const yearFile = { year, topN: n, lists: {}, albums: {} };
    timeline.years[year] = {};
    for (const [key, items] of Object.entries(lists)) {
      yearFile.lists[key] = items.map(a => a.id);
      for (const a of items) yearFile.albums[a.id] = yearFile.albums[a.id] || publicAlbum(a);
      timeline.years[year][key] = items[0].id;
      timeline.albums[items[0].id] = yearFile.albums[items[0].id];
    }
    // The year's top 10 too, so the site can pick a year's best album for
    // genre combinations ("rock or jazz, not pop") without loading the year file.
    timeline.pool[year] = lists.all.slice(0, 10).map(a => a.id);
    for (const id of timeline.pool[year]) timeline.albums[id] = yearFile.albums[id];
    yearFiles[year] = yearFile;
    report.push(yearReport(year, list, lists.all));
  }
  timeline.genres = GENRES.filter(g => genreYears[g] >= 5 || (SAMPLE_YEARS && genreYears[g] > 0));
  // How many albums a genre's release-order timeline shows before "Show all":
  // sized by how many well-reviewed (5+ reviews) albums the genre has in an
  // average year, so rock shows more than reggae (js/charts.js yearPage).
  // Averaged over 1960 to last year: the thin 1950s and the unfinished current year would drag it down.
  const perYear = Object.fromEntries(GENRES.map(g => [g, 0]));
  const fullYears = years.filter(y => y >= 1960 && y < new Date().getFullYear());
  for (const y of fullYears) for (const a of byYear.get(y)) if ((a.criticCount || 0) >= 5) for (const g of a.broad || []) if (g in perYear) perYear[g]++;
  timeline.releaseTop = Object.fromEntries(GENRES.map(g => { const n = perYear[g] / Math.max(1, fullYears.length); return [g, n >= 60 ? 30 : n >= 20 ? 20 : n >= 10 ? 15 : 10]; }));
  const allTime = allTimeChart(yearFiles, byYear);
  const allTimeFile = { generatedAt: timeline.generatedAt, pool: allTime.pool, weights: ALL_TIME.weights, albums: allTime.top.map(({ a, score, parts }, i) => {
    const pub = yearFiles[a.year].albums[a.id];
    pub.allTime = i + 1; // shown on the album page
    return { ...pub, year: a.year, rank: i + 1, score, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(1000 * v) / 10])) };
  }) };

  const unique = new Set(Object.values(yearFiles).flatMap(f => Object.keys(f.albums)));
  const inMain = new Set(Object.values(yearFiles).flatMap(f => f.lists.all));
  const header = [
    `# ${SAMPLE_YEARS ? "Chart preview" : "Chart build"}, ${new Date().toISOString().slice(0, 10)}`,
    "",
    summary,
    "",
    `Charted albums: ${inMain.size.toLocaleString()} in the main lists, ${unique.size.toLocaleString()} including genre lists.`,
    "",
    `One score for every chart: ${Object.entries(ALL_TIME.weights).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(", ")} (up to ${RAMP_START} years old: ${Object.entries(YOUNG_WEIGHTS).filter(([, w]) => w).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(", ")}; moving evenly to the full weights at ${RAMP_END}). ` +
      `Longevity, critics, chart peaks and sales are percentiles across every album 10+ years old with 5+ reviews; unrated albums count as average hearts (50/100). Awards only order albums within ${TIEBREAK} points of each other.`,
    "",
  ];
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, header.concat(report).join("\n") + "\n");

  if (SAMPLE_YEARS) {
    console.error(`Preview written to ${path.relative(root, reportPath)}; charts left unchanged.`);
    return;
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, "years"), { recursive: true });
  for (const [year, file] of Object.entries(yearFiles)) fs.writeFileSync(path.join(outDir, "years", `${year}.json`), JSON.stringify(file));
  fs.writeFileSync(path.join(outDir, "timeline.json"), JSON.stringify(timeline));
  fs.writeFileSync(path.join(outDir, "alltime.json"), JSON.stringify(allTimeFile));
  writeLookupFiles(byYear);
  console.error(`Done: ${years.length} years, genres: ${timeline.genres.join(", ")} (${mins(started)} min)`);
}

if (require.main === module) main().catch(err => { console.error(err.stack || err.message); process.exit(1); });
module.exports = { isAggregator, addWikipediaAcclaim, fixWikipedia, WIKIPEDIA_FIXES, proseSentences, editionRanksIn, withListRanks, wikiTableRows, listsFromWikitext, listEntryPoints, listLongevity, listSpan, sections, templates, templateParams, cleanWiki, reviewsFromWikitext, certUnitsFromWikitext, chartsFromWikitext, yearEndFromWikitext, marketOf, scoreYear, listPoints };
