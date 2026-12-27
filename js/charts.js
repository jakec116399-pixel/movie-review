// "Best albums by year" charts, built weekly by .github/workflows (see scripts/ and
// docs/chart-data.md for the data format). Every year is ranked by one combined
// "fusion" score. Loaded before app.js; uses its helpers (h, cover, openLog, app) at call time.

const Charts = (() => {
  const BASE = "data/charts";
  const DECADES = Array.from({ length: Math.floor((new Date().getFullYear() - 1950) / 10) + 1 }, (_, i) => 1950 + i * 10).reverse();
  let timeline = null;
  const yearCache = new Map();
  const descCache = new Map();

  async function loadJson(url) {
    const res = await fetch(url, { cache: "no-cache" }); // always check for freshly built charts
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`couldn't load chart data (${res.status})`);
    return res.json();
  }

  async function getTimeline() {
    if (!timeline) timeline = await loadJson(`${BASE}/timeline.json`);
    return timeline;
  }

  async function getYear(year) {
    if (!yearCache.has(year)) yearCache.set(year, await loadJson(`${BASE}/years/${year}.json`));
    return yearCache.get(year);
  }

  // AI descriptions, loaded only when a card is first flipped; one file per year.
  // A missing file means "no descriptions yet" ({}); a failed request isn't cached.
  function getDescriptions(year) {
    if (!descCache.has(year)) {
      const p = loadJson(`data/descriptions/${year}.json`).then(d => d || {});
      p.catch(() => descCache.delete(year));
      descCache.set(year, p);
    }
    return descCache.get(year);
  }

  let allTime = null;
  async function getAllTime() {
    if (!allTime) allTime = await loadJson(`${BASE}/alltime.json`);
    return allTime;
  }

  return { DECADES, getTimeline, getYear, getDescriptions, getAllTime };
})();

const spotifyUrl = album => `https://open.spotify.com/search/${encodeURIComponent(`${album.title} ${album.artist}`)}`;
const genreLabel = g => g === "all" ? "All genres" : g.replace(/(^|[\s-])([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace("R&b", "R&B");
// ---------- Genre filter ----------
// A filter is a set of included genres (an album needs any one of them) and
// excluded genres (an album must have none). In the URL: "rock,jazz,-pop";
// "all" means no filter.
function parseGenres(param, tl) {
  const f = { inc: [], exc: [] };
  for (const raw of String(param || "all").split(",")) {
    const g = raw.trim().replace(/^-/, "");
    if (!tl.genres.includes(g)) continue;
    const list = raw.trim().startsWith("-") ? f.exc : f.inc;
    if (!list.includes(g)) list.push(g);
  }
  return f;
}
const genreKey = f => [...f.inc, ...f.exc.map(g => `-${g}`)].join(",") || "all";
const isAllGenres = f => !f.inc.length && !f.exc.length;
// A filter the build already made a list for: everything, or one genre.
const simpleGenre = f => (isAllGenres(f) ? "all" : f.inc.length === 1 && !f.exc.length ? f.inc[0] : null);
const genreMatches = (album, f) => (!f.inc.length || f.inc.some(g => album.broad?.includes(g))) && !f.exc.some(g => album.broad?.includes(g));
function genreTitle(f) {
  const inc = f.inc.map(genreLabel);
  const incText = inc.length <= 2 ? inc.join(" & ") : `${inc.slice(0, -1).join(", ")} & ${inc[inc.length - 1]}`;
  const excText = f.exc.length ? `${incText ? " " : ""}(not ${f.exc.map(genreLabel).join(" or ")})` : "";
  return incText + excText;
}

// The year's top n for a filter: the build's own list when there is one,
// otherwise every charted album of the year that matches, best score first,
// with at most 2 (lists of 40) or 3 albums per artist, as in the build.
function filteredList(data, f, n) {
  const simple = simpleGenre(f);
  if (simple) return (data?.lists?.[simple] || []).map(id => data.albums[id]).filter(Boolean);
  const cap = n <= 40 ? 2 : 3, perArtist = new Map(), out = [];
  const albums = Object.values(data?.albums || {}).filter(a => genreMatches(a, f)).sort((a, b) => b.score - a.score);
  for (const a of albums) {
    const key = a.artistId || a.artist;
    if ((perArtist.get(key) || 0) >= cap) continue;
    perArtist.set(key, (perArtist.get(key) || 0) + 1);
    out.push(a);
    if (out.length === n) break;
  }
  return out;
}

const trim0 = s => s.replace(/\.0$/, "");
const compact = n => n >= 1e6 ? `${trim0((n / 1e6).toFixed(1))}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${trim0((n / 1e3).toFixed(1))}k` : String(n);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const safeUrl = url => typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;

// Chart size for a year: the largest topN key <= year.
function topNFor(tl, year) {
  const keys = Object.keys(tl.topN || {}).map(Number).filter(k => k <= year).sort((a, b) => b - a);
  return keys.length ? tl.topN[keys[0]] : 40;
}

// ---------- Score + breakdown ----------

// The album's metrics in plain words, e.g. "Listeners 11k (#3)". Only metrics that exist.
function scoreBreakdown(album) {
  const m = album.metrics || {};
  const rank = x => x.rank != null ? ` (#${x.rank})` : "";
  const parts = [];
  if (m.charts?.peaks) parts.push(`Peaked ${Object.entries(m.charts.peaks).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([k, v]) => `#${v} ${k}`).join(", ")}${rank(m.charts)}`);
  if (m.critics?.value != null && m.critics.count >= 3) parts.push(`Critics ${m.critics.value.toFixed(1)}/10${m.critics.count ? ` from ${plural(m.critics.count, "review")}` : ""}${rank(m.critics)}`);
  if (m.awards?.bonus) parts.push(`Awards +${m.awards.bonus}`);
  return parts;
}

function scoreBadge(album) {
  if (album.score == null) return null;
  const parts = scoreBreakdown(album);
  return h("span", { class: "badge score", title: [`Chart score ${album.score.toFixed(1)} of 100`, parts.join(" · ")].filter(Boolean).join("\n") },
    h("span", { class: "score-label" }, "Score"), " ", h("span", { class: "score-num" }, String(Math.round(album.score))));
}

// ---------- Honors ----------

const HONOR_PRIORITY = ["registry", "hall-of-fame", "award", "list"];
// Short catalogue-style kind labels for the album page's honours list (no emoji).
const HONOR_KIND = { award: "Won", registry: "Registry", "hall-of-fame": "Hall of Fame", list: "List", nomination: "Nominated", certification: "Certified" };

// Lists that count in the scores but aren't shown (Colin Larkin's Top 1000).
// Best-of lists shown on album pages: only Rolling Stone, Pitchfork and NME.
// Every main list still counts in the scores (RULES.md); the rest just aren't shown.
const SHOWN_LIST = /Rolling Stone's 500|Pitchfork|\bNME\b/i;
const NME_LABEL = "NME's Greatest Albums of All Time";
function shownHonors(album) {
  const all = (album.honors || []).filter(x => x.kind !== "list" || SHOWN_LIST.test(x.label || ""));
  // NME's three all-time lists (1985, 2003, 2013) show as one entry, like Rolling Stone's editions.
  const nme = all.filter(x => x.kind === "list" && /\bNME\b/.test(x.label || ""));
  if (nme.length < 2) return all;
  const ranks = nme.flatMap(x => x.ranks || []).sort((a, b) => b.year - a.year);
  const merged = { label: NME_LABEL, kind: "list", ...(ranks.length ? { ranks } : {}) };
  return [...all.filter(x => !nme.includes(x)), merged];
}

function shortHonor(honor) {
  const label = honor.label || "";
  if (honor.kind === "registry") return "National Recording Registry";
  let m = label.match(/^Grammy Award for (.+)$/i);
  if (m) return `Grammy: ${m[1]}`;
  const best = honor.ranks?.length ? ` · #${avgRank(honor)}` : "";
  m = label.match(/^(.+?)['’]s?\s+(\d+)\s+(Greatest|Best)\b/i);
  if (m) return `${m[1]} ${m[2]}${best}`;
  return label + best;
}

// One list, one place: several editions (Rolling Stone 2003/2012/2020) show as
// their average, "#57 · 3 editions"; a single edition as "#44 (2020)".
const avgRank = honor => Math.round(honor.ranks.reduce((t, r) => t + r.rank, 0) / honor.ranks.length);
const listPlaces = honor => {
  const ranks = honor.ranks || [];
  if (ranks.length < 2) return ranks.map(r => `#${r.rank} (${r.year})`).join("");
  return `#${avgRank(honor)} · ${ranks.length} editions`;
};

function honorBadge(honor) {
  return h("span", { class: `badge honor ${honor.kind}`, title: honor.label }, shortHonor(honor));
}

// Front of a card: at most two notable honors (registry, hall of fame, award, list),
// plus "+N more" for the rest (nominations and certifications are only on the back).
function frontHonors(album) {
  const all = shownHonors(album);
  const shown = all.filter(x => HONOR_PRIORITY.includes(x.kind))
    .sort((a, b) => HONOR_PRIORITY.indexOf(a.kind) - HONOR_PRIORITY.indexOf(b.kind))
    .slice(0, 2);
  const more = all.length - shown.length;
  return {
    shown: shown.map(honorBadge),
    more: more > 0 ? h("span", { class: "badge more", title: "See “About” for every honor" }, `+${more} more`) : null,
  };
}

function honorsList(album) {
  const all = shownHonors(album);
  if (!all.length) return null;
  const order = [...HONOR_PRIORITY, "nomination", "certification"];
  const sorted = all.slice().sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const item = x => h("li", { class: x.kind },
    h("span", { class: "honor-kind" }, HONOR_KIND[x.kind] || ""),
    h("span", { class: "honor-label" }, x.label, x.ranks?.length ? h("span", { class: "honor-places" }, listPlaces(x)) : null));
  const honours = sorted.filter(x => x.kind !== "list"), lists = sorted.filter(x => x.kind === "list");
  return h("div", { class: "honors-wrap" },
    honours.length ? h("section", { class: "about-honors" }, h("h4", null, "Honours"), h("ul", null, honours.map(item))) : null,
    lists.length ? h("section", { class: "about-honors about-lists" }, h("h4", null, "Best-of lists"), h("ul", null, lists.map(item))) : null);
}

// ---------- The "About" side of a card ----------

// Builds the about panel (description, source, honors, score breakdown).
// The description is fetched the first time load() is called.
function aboutPanel(album, year) {
  const desc = h("p", { class: "about-desc muted" }, "Loading description…");
  const source = h("p", { class: "about-source" });
  source.hidden = true;
  const parts = scoreBreakdown(album);
  let loading = null;

  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const all = await Charts.getDescriptions(year);
        const d = all[album.id];
        desc.classList.toggle("muted", !d?.text);
        desc.textContent = d?.text || "No description yet.";
        const url = safeUrl(d?.source) || safeUrl(album.wikipedia);
        if (url) {
          source.replaceChildren(h("a", { href: url, target: "_blank", rel: "noopener" }, d?.text ? "Source: Wikipedia" : "Read on Wikipedia"));
          source.hidden = false;
        }
      } catch {
        desc.textContent = "Couldn't load the description. Try again later.";
        loading = null; // let the next flip retry
      }
    })();
    return loading;
  }

  const el = h("div", { class: "about" },
    desc, source,
    honorsList(album),
    h("section", { class: "about-score" },
      h("h4", null, album.score != null ? `Chart score ${album.score.toFixed(1)}` : "Chart score"),
      parts.length ? h("ul", null, parts.map(p => h("li", null, p))) : h("p", { class: "muted" }, "No ranking details.")));
  return { el, load };
}

// ---------- Shared bits ----------

function decadeLabel(decade) {
  return decade === "all" ? "All decades" : `${decade}s`;
}

function chartsNotBuilt() {
  app.replaceChildren(h("div", { class: "status" },
    h("h1", null, "Charts aren't built yet"),
    h("p", null, "The chart data is made by the “Build album charts” job in the repo's Actions tab. It runs every Monday, and you can start it by hand with “Run workflow”. It takes about 15 minutes."),
  ));
}

// Album art that opens the album's own page (tracklist, ranking, scores, honours).
function coverArt(album, year, size = 250) {
  return h("a", { href: `#/album/${album.id}/${year}`, class: "cover-art", title: `Open “${album.title}”`, "aria-label": `Open “${album.title}”` },
    cover(album.id, album.title, size, album.artist));
}

function spotifyButton(album) {
  return h("a", { href: spotifyUrl(album), target: "_blank", rel: "noopener", class: "btn small spotify-btn", title: `Open “${album.title}” in Spotify` }, "Spotify ↗");
}

// Timeline cards: the art with the preview and Spotify buttons on top of it.
function coverWithButtons(album, year) {
  return h("div", { class: "cover-block" }, coverArt(album, year),
    h("div", { class: "cover-actions" }, Preview.button(album), spotifyButton(album)));
}

function artistLink(album) {
  return album.artistId
    ? h("a", { href: `#/artist/${album.artistId}`, class: "album-artist" }, album.artist)
    : h("span", { class: "album-artist" }, album.artist);
}

function chartFilters(tl, { decade, year, filter }) {
  const key = encodeURIComponent(genreKey(filter));
  const current = decade ?? String(Math.floor(year / 10) * 10);
  const decadeSel = h("button", { type: "button", class: "btn secondary decade-btn", "aria-haspopup": "dialog", "aria-expanded": "false" },
    current === "all" ? "All decades" : `${current}s`, caret());
  attachDecadePopover(decadeSel, () => current, d => { location.hash = `#/charts/${d}/${key}`; });
  return h("div", { class: "controls" }, decadeSel, genrePicker(tl, filter, f => {
    const k = encodeURIComponent(genreKey(f));
    keepScrollOnce = true; // changing genres shouldn't jump to the top of the page
    location.hash = year ? `#/year/${year}/${k}` : `#/charts/${decade}/${k}`;
  }));
}

// "Genres" button with a panel of chips. Tap a chip to include it, again to
// exclude it, again to clear it. Taps only change the chips; the list updates
// when the panel closes (Done, tapping outside it, or Escape).
function genrePicker(tl, filter, apply) {
  let pending = { inc: [...filter.inc], exc: [...filter.exc] };
  const stateOf = g => (pending.inc.includes(g) ? "inc" : pending.exc.includes(g) ? "exc" : "");
  const words = { inc: "included", exc: "excluded", "": "not used" };
  const marks = { inc: "✓", exc: "✕", "": "+" };

  const chips = tl.genres.map(g => {
    const mark = h("span", { class: "chip-mark", "aria-hidden": "true" });
    const chip = h("button", { type: "button", class: "genre-chip" }, mark, genreLabel(g));
    const paint = () => {
      const st = stateOf(g);
      chip.className = `genre-chip ${st}`.trim();
      mark.textContent = marks[st];
      chip.setAttribute("aria-label", `${genreLabel(g)}: ${words[st]}. Tap to change.`);
    };
    chip.addEventListener("click", () => {
      const st = stateOf(g);
      pending = { inc: pending.inc.filter(x => x !== g), exc: pending.exc.filter(x => x !== g) };
      if (st === "") pending.inc.push(g); else if (st === "inc") pending.exc.push(g);
      paint();
      update();
    });
    chip.paint = paint;
    paint();
    return chip;
  });

  const summaryText = h("span");
  const clearBtn = h("button", { type: "button", class: "btn small secondary", onclick: () => {
    pending = { inc: [], exc: [] };
    chips.forEach(c => c.paint());
    update();
  } }, "Clear all");
  const doneBtn = h("button", { type: "button", class: "btn small", onclick: () => { panel.open = false; } }, "Done");
  const update = () => {
    summaryText.textContent = isAllGenres(pending) ? "All genres" : genreTitle(pending);
    clearBtn.hidden = isAllGenres(pending);
  };

  const panel = h("details", { class: "genre-picker" },
    h("summary", null, h("span", { class: "muted" }, "Genres: "), summaryText),
    h("div", { class: "genre-panel" },
      h("p", { class: "muted genre-help" }, "Tap once to include (✓), twice to exclude (✕), three times to clear. Albums need any included genre and no excluded one. Press Done to update the list."),
      h("div", { class: "genre-chips" }, chips),
      h("div", { class: "genre-panel-actions" }, clearBtn, doneBtn)));
  update();

  const onOutside = e => { if (panel.open && !panel.contains(e.target)) panel.open = false; };
  const onKey = e => { if (panel.open && e.key === "Escape") panel.open = false; };
  panel.addEventListener("toggle", () => {
    if (panel.open) {
      document.addEventListener("click", onOutside, true);
      document.addEventListener("keydown", onKey);
      return;
    }
    document.removeEventListener("click", onOutside, true);
    document.removeEventListener("keydown", onKey);
    if (genreKey(pending) !== genreKey(filter)) apply(pending);
  });
  return panel;
}

function chartNote(tl) {
  const updated = tl.generatedAt ? new Date(tl.generatedAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "unknown";
  return h("p", { class: "muted chart-note" },
    "Ranked the same way as the all-time chart: longevity, critics, popularity and hearts from listeners here. Awards settle near-ties. Albums appear in every genre they belong to. Tap an album's art for its page (tracklist, ranking and scores), ▶ to hear 20 seconds of its best-known track, or Spotify to open it there. ",
    `Updated ${updated}.`);
}

// ---------- Decade timeline ----------

async function chartsPage(decadeParam, genreParam, t) {
  showLoading("Loading charts…");
  const tl = await Charts.getTimeline();
  if (t !== token) return;
  if (!tl) return chartsNotBuilt();

  const filter = parseGenres(genreParam, tl);
  const decade = /^\d{4}$/.test(decadeParam) ? decadeParam : "all";
  const years = Object.keys(tl.years).map(Number)
    .filter(y => decade === "all" || Math.floor(y / 10) * 10 === Number(decade))
    .sort((a, b) => a - b);
  setHeaderDecade(decade);

  const span = decade === "all" ? (years.length ? `${years[0]}–${years[years.length - 1]}` : "") : `${decade}s`;
  const title = isAllGenres(filter)
    ? (decade === "all" ? `Best albums of every year${span ? `, ${span}` : ""}` : `Best albums of the ${span}`)
    : `How ${genreTitle(filter)} developed${span ? `, ${span}` : ""}`;

  app.replaceChildren(
    h("h1", null, title),
    chartNote(tl),
    chartFilters(tl, { decade, filter }),
    decade === "all" && isAllGenres(filter) ? h("p", { class: "alltime-link" }, h("a", { href: "#/alltime" }, "Top 100 albums of all time →")) : "",
    years.length ? timelineView(tl, years, filter) : h("p", { class: "empty" }, "No rated albums for this decade yet."),
  );
}

// A card on the timeline that flips (3D) between the album and its "About" side.
// Both faces share a fixed-size box, so flipping never moves the layout.
function flipCard(album, year, front) {
  const about = aboutPanel(album, year);
  const card = h("div", { class: "tl-card flip-card" });
  const frontFace = h("div", { class: "flip-face flip-front" }, front);
  const backFace = h("div", { class: "flip-face flip-back", role: "region", inert: true, tabindex: "0", "aria-label": `About “${album.title}”` },
    h("p", { class: "about-head" },
      h("strong", null, album.title), h("br"),
      h("span", { class: "muted" }, `${album.artist} · ${year}`)),
    about.el);
  const btn = h("button", { type: "button", class: "flip-btn", "aria-pressed": "false", "aria-label": `About “${album.title}”`, title: "About this album" }, "i");

  function flip(on = !card.classList.contains("flipped")) {
    card.classList.toggle("flipped", on);
    frontFace.inert = on;
    backFace.inert = !on;
    btn.setAttribute("aria-pressed", String(on));
    btn.textContent = on ? "✕" : "i";
    btn.setAttribute("aria-label", on ? `Back to “${album.title}”` : `About “${album.title}”`);
    btn.title = on ? "Flip back" : "About this album";
    if (on) { backFace.scrollTop = 0; about.load(); }
  }
  btn.addEventListener("click", () => flip());
  card.addEventListener("keydown", e => {
    if (e.key === "Escape" && card.classList.contains("flipped")) { flip(false); btn.focus(); }
  });
  card.append(btn, h("div", { class: "flip-inner" }, frontFace, backFace));
  return card;
}

// A timeline: left to right on wide screens, top to bottom on phones (CSS decides).
// The year's best album for a filter. For combinations the candidates are the
// year's top 10 and each genre's #1 (all in timeline.json); if none of those
// match, the year file is loaded (returns a promise then).
function bestForYear(tl, year, filter) {
  const simple = simpleGenre(filter);
  if (simple) return tl.albums[tl.years[year]?.[simple]] || null;
  const ids = new Set([...(tl.pool?.[year] || []), ...Object.values(tl.years[year] || {})]);
  const best = [...ids].map(id => tl.albums[id]).filter(a => a && genreMatches(a, filter)).sort((a, b) => b.score - a.score)[0];
  if (best) return best;
  return Charts.getYear(year).then(data => filteredList(data, filter, 1)[0] || null);
}

function timelineView(tl, years, filter) {
  const genreText = isAllGenres(filter) ? "" : `${genreTitle(filter)} `;
  const key = encodeURIComponent(genreKey(filter));
  const items = years.map((year, i) => {
    const side = i % 2 ? "side-b" : "side-a"; // alternate above/below (left/right on phones)
    const found = bestForYear(tl, year, filter);
    if (found instanceof Promise) {
      const placeholder = h("li", { class: `tl-item ${side} empty-year` },
        h("div", { class: "tl-marker" }, h("span", { class: "tl-year" }, year), h("span", { class: "tl-dot", "aria-hidden": "true" })),
        h("div", { class: "tl-card" }, h("span", { class: "tl-card-year" }, year), h("p", { class: "muted" }, "Loading…")));
      found.then(album => placeholder.replaceWith(item(year, side, album))).catch(() => placeholder.replaceWith(item(year, side, null)));
      return placeholder;
    }
    return item(year, side, found);
  });

  function item(year, side, album) {
    const marker = h("div", { class: "tl-marker" },
      h("span", { class: "tl-year" }, year),
      h("span", { class: "tl-dot", "aria-hidden": "true" }));
    if (!album) {
      return h("li", { class: `tl-item ${side} empty-year` }, marker,
        h("div", { class: "tl-card" }, h("span", { class: "tl-card-year" }, year), h("p", { class: "muted" }, `No rated ${genreText}albums`)));
    }
    const logAlbum = { id: album.id, title: album.title, artist: album.artist, artistId: album.artistId, year: String(year) };
    const front = [
      h("span", { class: "tl-card-year" }, year),
      coverWithButtons(album, year),
      h("div", { class: "tl-info" },
        h("a", { href: `#/album/${album.id}/${year}`, class: "album-title", title: album.title }, album.title),
        artistLink(album),
        (({ shown, more }) => h("div", { class: "tl-badges" }, scoreBadge(album), more, shown))(frontHonors(album)),
        h("div", { class: "tl-actions" },
          h("a", { href: `#/year/${year}/${key}`, class: "zoom-link" }, `Top ${topNFor(tl, year)} →`),
          Store.has(album.id) ? ratingBadge(Store.get(album.id)) : h("button", { class: "btn small secondary", onclick: () => openLog(logAlbum) }, "+ Log"))),
    ];
    return h("li", { class: `tl-item ${side}` }, marker, flipCard(album, year, front));
  }

  const track = h("ol", { class: "timeline", tabindex: "0", "aria-label": "Timeline of best albums by year" }, items);
  const isHorizontal = () => track.scrollWidth > track.clientWidth + 1;
  const scrollByCards = dir => track.scrollBy({ left: dir * track.clientWidth * 0.8, behavior: "smooth" });

  // On desktop, let an ordinary mouse wheel move the timeline sideways,
  // until it reaches either end (then the page scrolls as usual).
  // A flipped card's text scrolls first if it is long.
  track.addEventListener("wheel", e => {
    if (!isHorizontal() || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const back = e.target.closest?.(".flip-back");
    if (back && back.scrollHeight > back.clientHeight + 1) {
      const top = back.scrollTop <= 0, bottom = back.scrollTop + back.clientHeight >= back.scrollHeight - 1;
      if (!((e.deltaY < 0 && top) || (e.deltaY > 0 && bottom))) return;
    }
    const atStart = track.scrollLeft <= 0, atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
    if ((e.deltaY < 0 && atStart) || (e.deltaY > 0 && atEnd)) return;
    e.preventDefault();
    track.scrollLeft += e.deltaY;
  }, { passive: false });

  const wrap = h("div", { class: "timeline-wrap" },
    h("button", { class: "tl-nav prev", "aria-label": "Scroll timeline left", onclick: () => scrollByCards(-1) }, "‹"),
    track,
    h("button", { class: "tl-nav next", "aria-label": "Scroll timeline right", onclick: () => scrollByCards(1) }, "›"));
  // Only show the arrow buttons when there is something to scroll to.
  new ResizeObserver(() => wrap.classList.toggle("scrollable", isHorizontal())).observe(track);
  return wrap;
}

// ---------- Year page ----------

async function yearPage(yearParam, genreParam, t) {
  const year = Number(yearParam);
  showLoading(`Loading ${year}…`);
  const [tl, data] = await Promise.all([Charts.getTimeline(), Charts.getYear(year)]);
  if (t !== token) return;
  if (!tl) return chartsNotBuilt();

  const filter = parseGenres(genreParam, tl);
  const topNYear = data?.topN || topNFor(tl, year);
  // Rank within the year, then show in release order.
  const ranked = filteredList(data, filter, topNYear).map((a, i) => ({ ...a, rank: i + 1 }));
  const chronological = ranked.slice().sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.rank - b.rank);
  const topN = data?.topN || topNFor(tl, year);
  const decade = Math.floor(year / 10) * 10;
  setHeaderDecade(String(decade));

  const allYears = Object.keys(tl.years).map(Number).sort((a, b) => a - b);
  const prev = allYears.filter(y => y < year).pop();
  const next = allYears.find(y => y > year);
  const g = encodeURIComponent(genreKey(filter));
  const genreText = isAllGenres(filter) ? "" : `${genreTitle(filter)} `;
  const list = h("div", { class: "year-list" });
  const orderNote = h("p", { class: "muted" });
  let toggleBtns = [];

  app.replaceChildren(
    h("p", { class: "crumbs" },
      h("a", { href: `#/charts/${decade}/${g}` }, `← The ${decade}s`),
      h("span", { class: "year-nav" },
        prev ? h("a", { href: `#/year/${prev}/${g}` }, `‹ ${prev}`) : null,
        next ? h("a", { href: `#/year/${next}/${g}` }, `${next} ›`) : null)),
    h("h1", null, `Top ${topN} ${genreText}albums of ${year}`),
    chartNote(tl),
    chartFilters(tl, { year, filter }),
    ranked.length ? sortToggle() : "",
    ranked.length ? orderNote : "",
    ranked.length
      ? list
      : h("p", { class: "empty" }, `No rated ${genreText}albums for ${year}.`),
  );
  showOrder(yearOrder());

  // "Release order" / "Ranking" switch; the choice is remembered across years and visits.
  function sortToggle() {
    const opts = [["date", "Release order"], ["rank", "Ranking"]];
    const btns = opts.map(([key, label]) => h("button", { type: "button", "data-order": key, "aria-pressed": "false",
      onclick: () => { setYearOrder(key); showOrder(key); } }, label));
    toggleBtns = btns;
    return h("div", { class: "sort-toggle", role: "group", "aria-label": "Sort albums by" }, h("span", { class: "muted" }, "Sort by"), btns);
  }
  function showOrder(order) {
    if (order === "rank") {
      list.className = "year-list";
      list.replaceChildren(...ranked.map(album => yearRow(album, year)));
    } else {
      // Release order as a timeline, a dot per month.
      list.className = "year-timeline";
      const months = groupBy(chronological, a => monthOf(a.date));
      months.sort(([x], [y]) => (x === "Date unknown") - (y === "Date unknown")); // undated last
      list.replaceChildren(timeline(months, as => h("ol", { class: "year-list" }, as.map(album => yearRow(album, year)))));
    }
    for (const b of toggleBtns) b.setAttribute("aria-pressed", String(b.dataset.order === order));
    orderNote.textContent = (order === "rank" ? "Shown by ranking, best first." : "Shown in release order. The # is each album's rank for the year.")
      + (ranked.length && ranked.length < topN ? ` Only ${ranked.length} qualified.` : "");
  }
}

// ---------- All time ----------
// The top 100 across every year, scored against the whole pool (build-charts.js
// allTimeChart), not within each year.
async function allTimePage(t) {
  showLoading("Loading the all-time list…");
  const data = await Charts.getAllTime();
  if (t !== token) return;
  if (!data) return chartsNotBuilt();
  setHeaderDecade("");
  app.replaceChildren(
    h("p", { class: "crumbs" }, h("a", { href: "#/charts/all/all" }, "← Every year")),
    h("h1", null, `Top ${data.albums.length} albums of all time`),
    h("ol", { class: "year-list" }, data.albums.map(album => {
      const row = yearRow(album, album.year);
      const rank = row.querySelector(".rank");
      rank.title = `#${album.rank} of all time`;
      return row;
    })),
  );
}

// "1971-03-05" -> "March"; just a year (or nothing) -> "Date unknown".
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthOf = date => MONTHS[Number(String(date || "").slice(5, 7)) - 1] || "Date unknown";

function yearOrder() {
  try { return localStorage.getItem("yearOrder") === "rank" ? "rank" : "date"; } catch { return "date"; }
}
function setYearOrder(order) {
  try { localStorage.setItem("yearOrder", order); } catch {}
}

// One compact row; "About" expands a panel in place (built on first open).
function yearRow(album, year) {
  const logAlbum = { id: album.id, title: album.title, artist: album.artist, artistId: album.artistId, year: String(year) };
  const mine = Store.get(album.id);
  const date = album.date || "";
  const panelId = `about-${album.id}`;
  let about = null;
  const panel = h("div", { class: "year-about", id: panelId, role: "region", "aria-label": `About “${album.title}”` });
  panel.hidden = true;
  const btn = h("button", { type: "button", class: "about-btn", title: "About this album", "aria-label": `About “${album.title}”`, "aria-expanded": "false", "aria-controls": panelId }, "i");
  btn.addEventListener("click", () => {
    const open = panel.hidden;
    if (open && !about) { about = aboutPanel(album, year); panel.append(about.el); }
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "✕" : "i";
    btn.title = open ? "Close" : "About this album";
    row.classList.toggle("open", open);
    if (open) about.load();
  });

  const row = h("li", { class: "year-row" },
    h("span", { class: "rank", title: `Ranked #${album.rank} for ${year}` }, `#${album.rank}`),
    coverArt(album, year),
    h("div", { class: "year-row-info" },
      h("a", { href: `#/album/${album.id}/${year}`, class: "album-title" }, album.title),
      artistLink(album),
      h("span", { class: "album-meta" }, [formatDate(date.length === 10 ? date : "") || date, (album.genres || []).slice(0, 4).join(", ")].filter(Boolean).join(" · ")),
      (({ shown, more }) => h("div", { class: "row-badges" }, scoreBadge(album), shown, more))(frontHonors(album))),
    btn,
    h("div", { class: "year-row-foot" },
      h("div", { class: "listen" }, Preview.button(album), spotifyButton(album)),
      h("div", { class: "mine" },
        mine ? ratingBadge(mine) : null,
        h("button", { class: "btn small" + (mine ? " secondary" : ""), onclick: () => openLog(logAlbum) }, mine ? "Edit" : "+ Log"))),
    panel);
  return row;
}

// ---------- Album page: "In the charts" section ----------

// The album's place in its year's chart, its percentile in each dimension
// (0–100: the share of that year's albums it beat) and its honours.
// Where it places in each of its genres that year: [[genre, rank]], best first.
function genreRanks(lists, album) {
  return (album.broad || []).map(g => [g, (lists?.[g] || []).indexOf(album.id) + 1]).filter(([, r]) => r > 0).sort((a, b) => a[1] - b[1]);
}

// The album's place in its year, shown beside the album type at the top of its page.
function albumRankLink(year, rank, topN, allTime) {
  const yearLink = h("a", { href: `#/year/${year}`, class: "rank-link" },
    rank ? `#${rank} of the Top ${topN} albums of ${year}` : `In ${year}'s genre charts (outside the main Top ${topN})`);
  return allTime ? [yearLink, " · ", h("a", { href: "#/alltime", class: "rank-link" }, `#${allTime} of all time`)] : yearLink;
}

// Critics: the album's own average. Under 8 reviews it counts for less (the
// builder's CRITIC_FULL_AT); with none, albums 10+ years old leave critics out
// and younger ones count as a typical score.
function criticsBar(parts, m, year) {
  const n = m.critics?.count || 0, young = new Date().getFullYear() - Number(year) < 10;
  if (!n) return ["Critics", young ? parts.critics : null, young ? "No reviews found (counted as average)" : "No reviews found (not counted)"];
  return ["Critics", parts.critics, `${m.critics.value.toFixed(1)}/10 from ${plural(n, "review")}${n < 8 ? " (fewer than 8, so critics count for less)" : ""}`];
}

// Popularity: chart peaks and certified sales as one bar, weighted as the score
// weighs them (15 to 5 for albums 10+ years old, 30 to 15 for younger ones;
// chart peaks alone when no certifications were found).
function popularityBar(parts, year) {
  if (parts.charts == null) return null;
  if (parts.sales == null) return parts.charts;
  const [c, s] = new Date().getFullYear() - Number(year) < 10 ? [30, 15] : [15, 5];
  return Math.round((c * parts.charts + s * parts.sales) / (c + s));
}

function albumChartSection(album, year, rank, topN, lists) {
  const m = album.metrics || {}, parts = m.parts || {};
  const peaks = m.charts?.peaks ? Object.entries(m.charts.peaks).sort((a, b) => a[1] - b[1]).map(([k, v]) => `#${v} ${k}`).join(", ") : null;
  // One score for every chart (build-charts.js scoreAlbum): the same bars as the
  // all-time chart. Only what's known has a bar.
  const dims = [
    // Longevity: best-of lists, from 10 years after release (no bar before that).
    "lists" in parts ? ["Longevity", parts.lists, null] : null,
    criticsBar(parts, m, year),
    ["Popularity", popularityBar(parts, year), [
      peaks ? `Peaked ${peaks}` : "No chart peaks found in the big markets",
      m.sales ? `About ${compact(m.sales.value)} units certified` : null,
    ].filter(Boolean).join(" · ")],
    // I ♥ Music: hearts from the site's own listeners.
    [h("span", { class: "ilm-label" }, "I", heart(1), "Music"), parts.iLoveMusic,
      m.iLoveMusic ? `${m.iLoveMusic.hearts} ${m.iLoveMusic.hearts === 1 ? "heart" : "hearts"} from ${plural(m.iLoveMusic.count, "listener")}` : "No hearts yet (counted as average)"],
  ];
  const bar = (label, pct, note) => h("div", { class: "dim" },
    h("div", { class: "dim-top" }, h("span", null, label), h("strong", null, pct != null ? pct : "–")),
    h("div", { class: "dim-bar", "aria-hidden": "true" }, h("span", { style: `width:${Math.max(0, Math.min(100, pct || 0))}%` })),
    note ? h("p", { class: "muted dim-note" }, note) : null);
  return h("section", { class: "album-chart" },
    h("h2", null, "In the charts"),
    h("p", { class: "album-rank" },
      album.score != null ? h("span", { class: "badge score" }, h("span", { class: "score-label" }, "Score"), " ", h("span", { class: "score-num" }, String(Math.round(album.score)))) : null,
      m.awards?.bonus ? h("span", { class: "badge score awards" }, h("span", { class: "score-label" }, "Awards"), " ", h("span", { class: "score-num" }, `+${m.awards.bonus}`)) : null),
    (() => {
      const gr = genreRanks(lists, album);
      return gr.length ? h("p", { class: "genre-ranks" }, gr.map(([g, r], i) => [i ? h("span", { class: "sep", "aria-hidden": "true" }, "·") : null,
        h("a", { href: `#/year/${year}/${encodeURIComponent(g)}` }, `#${r} in ${genreLabel(g)}`)]).flat().filter(Boolean)) : "";
    })(),
    parts.critics != null
      ? h("div", { class: "dims" }, dims.filter(Boolean).map(d => bar(...d)))
      : h("p", { class: "muted" }, "Dimension scores appear after the next chart update."),
    // A section, not a score: honours and best-of lists, headed like the bars above.
    h("div", { class: "recognition" },
      h("div", { class: "dim-top" }, h("span", null, "Recognition")),
      honorsList(album) || h("p", { class: "muted" }, "No awards or honours recorded.")));
}
