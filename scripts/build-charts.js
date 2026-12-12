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

// How much each signal counts (sums to 1).
const WEIGHTS = { listeners: 0.25, wikipedias: 0.20, honors: 0.18, critics: 0.17, community: 0.18, sales: 0.02,
  ...(process.env.WEIGHTS ? JSON.parse(process.env.WEIGHTS) : {}) }; // WEIGHTS='{"critics":0.2}' to experiment

const SAMPLE_YEARS = process.env.YEARS ? new Set(process.env.YEARS.split(",").map(s => Number(s.trim()))) : null;
const UA = "listenography-charts/0.3 (personal music site; GitHub Actions)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isChristmas = (title, genres) => /\bchristmas\b|\bxmas\b/i.test(title) || genres.some(g => /christmas|holiday/.test(g));
// US-only and other repackaged albums that MusicBrainz and Wikidata list as regular albums.
const KNOWN_COMPILATIONS = /^the beatles — (introducing… the beatles|meet the beatles!|the beatles’ second album|something new|beatles ’65|the early beatles|beatles vi|yesterday and today|hey jude)$|^the rolling stones — (12 x 5|the rolling stones, now!|december’s children \(and everybody’s\)|big hits \(high tide and green grass\)|flowers|england’s newest hit makers)$/i;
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
const metricsIdx = args.indexOf("--from-metrics");
const FROM_METRICS = metricsIdx >= 0 && args.splice(metricsIdx, 1).length > 0;
const zlib = require("zlib");
const metricsDir = path.join(__dirname, "..", "sources", "metrics");
const inputPath = args[0];
const root = path.join(__dirname, "..");
const outDir = path.join(root, "data", "charts");
const reportPath = path.join(root, "reports", SAMPLE_YEARS ? "chart-preview.md" : "chart-build.md");

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const genreTests = GENRES.map(g => new RegExp(`(^|[^a-z&])${escapeRe(g)}($|[^a-z&])`));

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
  if (isChristmas(title, genres) || COMPILATION_TITLE.test(title)) return;
  const credit = rg["artist-credit"] || [];
  if (KNOWN_COMPILATIONS.test(`${credit.map(c => (c.name || "") + (c.joinphrase || "")).join("")} — ${title}`.replace(/'/g, "’"))) return;
  albums.set(rg.id, {
    id: rg.id,
    title,
    artist: credit.map(c => (c.name || c.artist?.name || "") + (c.joinphrase || "")).join("") || "Unknown artist",
    artistId: credit[0]?.artist?.id || null,
    year,
    date,
    genres: genres.slice(0, 3),
    broad: GENRES.filter((g, i) => genres.some(name => genreTests[i].test(name))),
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
      if (b.article) a.wikipedia = b.article.value;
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
function addReviews(a, list) {
  a.reviews = a.reviews || [];
  for (const r of list) {
    const key = reviewerKey(r.by);
    if (r.score == null || (key && a.reviews.some(x => reviewerKey(x.by) === key))) continue;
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
  [/Apple Music 100 Best Albums/i, "Apple Music 100 Best Albums", "list"],
];

function honorsFromWikitext(text) {
  const prose = cleanWiki(text.replace(/\{\{[^{}]*\}\}/g, " "));
  return ARTICLE_HONORS.filter(([re]) => re.test(prose)).map(([, label, kind]) => ({ label, kind }));
}

async function addWikipediaAcclaim(list) {
  const byTitle = new Map();
  for (const a of list) {
    if (!a.wikipedia) continue;
    const title = decodeURIComponent(a.wikipedia.split("/wiki/")[1] || "").replace(/_/g, " ");
    if (title) byTitle.set(title, a);
  }
  const titles = [...byTitle.keys()];
  let withReviews = 0, withLists = 0;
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
      const honors = honorsFromWikitext(text);
      if (honors.length) withLists++;
      a.honors = a.honors || [];
      for (const h of honors) if (!a.honors.some(x => x.kind === h.kind && x.label.toLowerCase() === h.label.toLowerCase())) a.honors.push(h);
    }
    await sleep(200);
    if ((i / 50) % 100 === 99) console.error(`…Wikipedia: ${i + 50} of ${titles.length} articles`);
  }
  console.error(`Wikipedia: ${titles.length} articles read, ${withReviews} with review scores, ${withLists} naming best-of lists or honours`);
}

// ---------- 5. Score ----------

const round1 = x => Math.round(x * 10) / 10;

function honorPoints(a) {
  let pts = 0;
  for (const h of a.honors || []) {
    if (h.kind === "certification") pts += certPoints(h.label);
    else pts += HONOR_POINTS[h.kind] + (h.kind === "award" && MAJOR_AWARD.test(h.label) ? 5 : 0);
  }
  return pts;
}

// Rank (1 = best) of each album for one signal within the year; ties share a rank.
function rankBy(list, name, valueOf) {
  const have = list.filter(a => valueOf(a) != null).sort((x, y) => valueOf(y) - valueOf(x));
  have.forEach((a, i) => {
    a._rank[name] = i > 0 && valueOf(have[i - 1]) === valueOf(a) ? have[i - 1]._rank[name] : i + 1;
  });
}

const clip = x => Math.max(0, Math.min(1, x));
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// 0 at the year's median (or below), 1 for the year's best, on a log scale.
function logScale(list, valueOf) {
  const vals = list.map(valueOf).filter(v => v > 0);
  const lo = Math.log10(Math.max(1, median(vals))), hi = Math.log10(Math.max(2, ...vals));
  return a => (valueOf(a) > 0 && hi > lo ? clip((Math.log10(valueOf(a)) - lo) / (hi - lo)) : 0);
}

function scoreYear(list) {
  for (const a of list) a._rank = {};
  // Critic and community scores are pulled toward a typical value when based
  // on few reviews/votes, so one 10/10 doesn't beat twenty 9/10s. Albums with
  // no score at all get that typical value.
  const critVal = a => (a.criticCount ? (a.critics * a.criticCount + 7.5 * 2) / (a.criticCount + 2) : null);
  const commVal = a => (a.votes >= 3 && a.rating != null ? (a.rating * 2 * a.votes + 7 * 10) / (a.votes + 10) : null);
  const listeners = logScale(list, a => a.listeners);
  const wikipedias = logScale(list, a => a.wikipedias || 0);
  rankBy(list, "listeners", a => (a.listeners > 0 ? a.listeners : null));
  rankBy(list, "wikipedias", a => (a.wikipedias > 0 ? a.wikipedias : null));
  rankBy(list, "critics", critVal);
  rankBy(list, "community", commVal);
  rankBy(list, "honors", a => (honorPoints(a) > 0 ? honorPoints(a) : null));
  rankBy(list, "sales", a => a.sales || null);
  for (const a of list) {
    const parts = {
      listeners: listeners(a),
      wikipedias: wikipedias(a),
      critics: clip(((critVal(a) ?? 7.5) - 6) / 4),
      community: clip(((commVal(a) ?? 7) - 5) / 4.5),
      honors: Math.min(1, Math.sqrt(honorPoints(a) / 12)),
      sales: a.sales ? clip(Math.log10(a.sales / 1e5) / 2) : 0,
    };
    a.score = round1(100 * Object.entries(WEIGHTS).reduce((t, [k, w]) => t + w * parts[k], 0));
    a.commVal = commVal(a);
  }
  list.sort((x, y) => y.score - x.score || y.listeners - x.listeners);
}

function publicAlbum(a) {
  const m = {};
  if (a.listeners) m.listeners = { value: a.listeners, plays: a.plays, rank: a._rank.listeners };
  if (a.wikipedias) m.wikipedias = { value: a.wikipedias, rank: a._rank.wikipedias };
  if (a.criticCount) m.critics = { value: round1(a.critics), count: a.criticCount, rank: a._rank.critics };
  if (a.commVal != null) m.community = { value: round1(a.rating * 2), votes: a.votes, rank: a._rank.community };
  if (a._rank.honors) m.honors = { value: round1(honorPoints(a)), rank: a._rank.honors };
  if (a.sales) m.sales = { value: a.sales, rank: a._rank.sales };
  const order = { registry: 0, "hall-of-fame": 1, award: 2, list: 3, nomination: 4, certification: 5 };
  return {
    id: a.id, title: a.title, artist: a.artist, artistId: a.artistId, date: a.date,
    genres: a.genres, broad: a.broad, score: a.score,
    wikipedia: a.wikipedia || null,
    honors: (a.honors || []).sort((x, y) => order[x.kind] - order[y.kind]),
    metrics: m,
  };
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
    `${candidates.length} candidates. Of the top ${top.length}: listeners ${pctOf(count(a => a.listeners), top.length)}, ` +
      `Wikipedia ${pctOf(count(a => a.wikipedias), top.length)}, critic scores ${pctOf(count(a => a.criticCount), top.length)}, ` +
      `MusicBrainz ratings ${pctOf(count(a => a.commVal != null), top.length)}, honors ${pctOf(count(a => a._rank.honors), top.length)}, ` +
      `sales ${pctOf(count(a => a.sales), top.length)}, English Wikipedia article ${pctOf(count(a => a.wikipedia), top.length)}.`,
    "",
    "| # | Album | Score | Listeners | Wikipedias | Critics | Honors |",
    "|---|---|---|---|---|---|---|",
  ];
  top.slice(0, 25).forEach((a, i) => out.push(
    `| ${i + 1} | ${a.artist.replace(/\|/g, "/")} — ${a.title.replace(/\|/g, "/")} | ${a.score} | ${a.listeners || ""} | ${a.wikipedias || ""} | ` +
    `${a.criticCount ? `${round1(a.critics)} (${a.criticCount})` : ""} | ${(a.honors || []).filter(h => h.kind !== "nomination").map(h => h.label).slice(0, 3).join("; ").replace(/\|/g, "/")} |`));
  out.push("");
  return out.join("\n");
}

// Saves each year's strongest candidates with everything collected about them,
// and returns just those, so a normal build and --from-metrics rank the same pool.
const SAVED_FIELDS = ["id", "title", "artist", "artistId", "year", "date", "genres", "broad", "rating", "votes", "listeners", "plays",
  "wikipedias", "wikipedia", "honors", "sales", "criticCount", "critics", "reviews"];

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
  fs.mkdirSync(metricsDir, { recursive: true });
  for (const [year, list] of pool) {
    const rows = list.map(a => Object.fromEntries(SAVED_FIELDS.filter(k => a[k] != null).map(k => [k, a[k]])));
    fs.writeFileSync(path.join(metricsDir, `${year}.json.gz`), zlib.gzipSync(JSON.stringify({ ...meta, year, albums: rows })));
  }
}

function loadMetrics() {
  const byYear = new Map();
  for (const file of fs.readdirSync(metricsDir).filter(f => f.endsWith(".json.gz")).sort()) {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(metricsDir, file))));
    if (SAMPLE_YEARS && !SAMPLE_YEARS.has(data.year)) continue;
    dumpName = data.dump || dumpName;
    byYear.set(data.year, data.albums.map(a => ({ honors: [], ...a }))
      .filter(a => !KNOWN_COMPILATIONS.test(`${a.artist} — ${a.title}`.replace(/'/g, "’"))));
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

async function main() {
  const started = Date.now();
  const { byYear, summary } = FROM_METRICS
    ? { byYear: loadMetrics(), summary: "Re-ranked from saved metrics (sources/metrics)." }
    : await collect(started);
  const years = [...byYear.keys()].sort((a, b) => a - b);

  const timeline = { generatedAt: new Date().toISOString(), dump: dumpName, method: "fusion", topN: TOP_N, genres: [], years: {}, albums: {} };
  const genreYears = Object.fromEntries(GENRES.map(g => [g, 0]));
  const yearFiles = {};
  const report = [];

  for (const year of years) {
    const list = byYear.get(year);
    scoreYear(list);
    const n = topNFor(year);
    const lists = { all: pick(list, n) };
    for (const g of GENRES) {
      const inGenre = pick(list.filter(a => a.broad.includes(g)), n);
      if (inGenre.length >= 3) { lists[g] = inGenre; genreYears[g]++; }
    }
    const yearFile = { year, topN: n, lists: {}, albums: {} };
    timeline.years[year] = {};
    for (const [key, items] of Object.entries(lists)) {
      yearFile.lists[key] = items.map(a => a.id);
      for (const a of items) yearFile.albums[a.id] = yearFile.albums[a.id] || publicAlbum(a);
      timeline.years[year][key] = items[0].id;
      timeline.albums[items[0].id] = yearFile.albums[items[0].id];
    }
    yearFiles[year] = yearFile;
    report.push(yearReport(year, list, lists.all));
  }
  timeline.genres = GENRES.filter(g => genreYears[g] >= 5 || (SAMPLE_YEARS && genreYears[g] > 0));

  const unique = new Set(Object.values(yearFiles).flatMap(f => Object.keys(f.albums)));
  const inMain = new Set(Object.values(yearFiles).flatMap(f => f.lists.all));
  const header = [
    `# ${SAMPLE_YEARS ? "Chart preview" : "Chart build"}, ${new Date().toISOString().slice(0, 10)}`,
    "",
    summary,
    "",
    `Charted albums: ${inMain.size.toLocaleString()} in the main lists, ${unique.size.toLocaleString()} including genre lists.`,
    "",
    `Weights: ${Object.entries(WEIGHTS).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(", ")}.`,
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
  console.error(`Done: ${years.length} years, genres: ${timeline.genres.join(", ")} (${mins(started)} min)`);
}

main().catch(err => { console.error(err.stack || err.message); process.exit(1); });
