// "Best albums by year" charts, built weekly from MusicBrainz community ratings
// by .github/workflows/build-charts.yml (see scripts/build-charts.js).
// Loaded before app.js; uses its helpers (h, cover, openLog, app) at call time.

const Charts = (() => {
  const BASE = "data/charts";
  const DECADES = Array.from({ length: Math.floor((new Date().getFullYear() - 1950) / 10) + 1 }, (_, i) => 1950 + i * 10).reverse();
  let timeline = null;
  const yearCache = new Map();

  async function loadJson(url) {
    const res = await fetch(url);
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

  return { DECADES, getTimeline, getYear };
})();

const spotifyUrl = album => `https://open.spotify.com/search/${encodeURIComponent(`${album.title} ${album.artist}`)}`;
const genreLabel = g => g === "all" ? "All genres" : g.replace(/(^|[\s-])([a-z])/g, (m, p, c) => p + c.toUpperCase()).replace("R&b", "R&B");
const communityRating = album => `${(album.rating * 2).toFixed(1)}/10`;
const compact = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
const isListenYear = (tl, year) => !!tl.listenYears && year >= tl.listenYears[0] && year <= tl.listenYears[1];

// One badge per album: listeners (+ rating) for listening-ranked years,
// community rating for the rest. Hover shows the full breakdown.
function scoreBadge(album) {
  if (album.method === "listening") {
    const parts = [`${album.listeners.toLocaleString()} ListenBrainz listeners`, `${album.plays.toLocaleString()} plays (${(album.plays / album.listeners).toFixed(1)} each)`];
    if (album.critics != null) parts.push(`critics ${album.critics}/10 (${album.criticCount} review${album.criticCount === 1 ? "" : "s"})`);
    if (album.votes >= 3 && album.rating != null) parts.push(`MusicBrainz ${communityRating(album)} from ${album.votes} votes`);
    const rated = album.quality != null ? ` · ${album.quality.toFixed(1)}/10` : "";
    return h("span", { class: "badge", title: parts.join("\n") }, `${compact(album.listeners)} listeners${rated}`);
  }
  return h("span", { class: "badge", title: `MusicBrainz rating ${album.rating}/5 from ${album.votes} votes` }, `${communityRating(album)} · ${album.votes} votes`);
}

function decadeLabel(decade) {
  return decade === "all" ? "All decades" : `${decade}s`;
}

function chartsNotBuilt() {
  app.replaceChildren(h("div", { class: "status" },
    h("h1", null, "Charts aren't built yet"),
    h("p", null, "The chart data is made by the “Build album charts” job in the repo's Actions tab. It runs every Monday, and you can start it by hand with “Run workflow”. It takes about 15 minutes."),
  ));
}

function spotifyCover(album, size = 250) {
  return h("a", { href: spotifyUrl(album), target: "_blank", rel: "noopener", class: "spotify-cover", title: `Find “${album.title}” on Spotify` },
    cover(album.id, album.title, size),
    h("span", { class: "spotify-tag" }, "▶ Spotify"));
}

function chartFilters(tl, { decade, year, genre }) {
  const decadeSel = h("select", { "aria-label": "Decade", onchange: e => { location.hash = `#/charts/${e.target.value}/${encodeURIComponent(genre)}`; } },
    h("option", { value: "all" }, "All decades"),
    Charts.DECADES.map(d => h("option", { value: String(d) }, `${d}s`)));
  decadeSel.value = decade ?? String(Math.floor(year / 10) * 10);

  const genreSel = h("select", { "aria-label": "Genre", onchange: e => {
    const g = encodeURIComponent(e.target.value);
    location.hash = year ? `#/year/${year}/${g}` : `#/charts/${decade}/${g}`;
  } },
    h("option", { value: "all" }, "All genres"),
    tl.genres.map(g => h("option", { value: g }, genreLabel(g))));
  genreSel.value = tl.genres.includes(genre) ? genre : "all";

  return h("div", { class: "controls" }, decadeSel, genreSel);
}

function chartNote(tl, years) {
  const updated = tl.generatedAt ? new Date(tl.generatedAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "unknown";
  const listening = years.some(y => isListenYear(tl, y));
  const community = years.some(y => !isListenYear(tl, y));
  const parts = [];
  if (listening) parts.push(`${tl.listenYears[0]}s albums are ranked by how many people listen on ListenBrainz and how often they replay them, nudged up or down by critic and MusicBrainz ratings where those exist. Christmas albums are left out. Hover a score for the details.`);
  if (community) parts.push(`${listening ? "Other years are" : "Ranked"} by MusicBrainz community ratings: albums need at least ${tl.minVotes} votes and a genre tag, and albums with few votes are weighted toward the average.`);
  return h("p", { class: "muted chart-note" }, `${parts.join(" ")} Click a cover to find the album on Spotify. Updated ${updated}.`);
}

async function chartsPage(decadeParam, genreParam, t) {
  showLoading("Loading charts…");
  const tl = await Charts.getTimeline();
  if (t !== token) return;
  if (!tl) return chartsNotBuilt();

  const genre = tl.genres.includes(genreParam) ? genreParam : "all";
  const decade = /^\d{4}$/.test(decadeParam) ? decadeParam : "all";
  const years = Object.keys(tl.years).map(Number)
    .filter(y => decade === "all" || Math.floor(y / 10) * 10 === Number(decade))
    .sort((a, b) => a - b);
  document.getElementById("decade-select").value = decade;

  const title = decade === "all"
    ? `Best albums of every year${years.length ? `, ${years[0]}–${years[years.length - 1]}` : ""}`
    : `Best albums of the ${decade}s`;

  app.replaceChildren(
    h("h1", null, genre === "all" ? title : `${title}: ${genreLabel(genre)}`),
    chartNote(tl, years),
    chartFilters(tl, { decade, genre }),
    years.length ? timelineView(tl, years, genre) : h("p", { class: "empty" }, "No rated albums for this decade yet."),
  );
}

// A timeline: left to right on wide screens, top to bottom on phones (CSS decides).
function timelineView(tl, years, genre) {
  const items = years.map((year, i) => {
    const side = i % 2 ? "side-b" : "side-a"; // alternate above/below (left/right on phones)
    const id = tl.years[year][genre];
    const album = id && tl.albums[id];
    const marker = h("div", { class: "tl-marker" },
      h("span", { class: "tl-year" }, year),
      h("span", { class: "tl-dot", "aria-hidden": "true" }));
    if (!album) {
      return h("li", { class: `tl-item ${side} empty-year` }, marker,
        h("div", { class: "tl-card" }, h("span", { class: "tl-card-year" }, year), h("p", { class: "muted" }, `No rated ${genreLabel(genre)} albums`)));
    }
    const logAlbum = { id: album.id, title: album.title, artist: album.artist, artistId: album.artistId, year: String(year) };
    return h("li", { class: `tl-item ${side}` }, marker,
      h("div", { class: "tl-card" },
        h("span", { class: "tl-card-year" }, year),
        spotifyCover(album),
        h("div", { class: "tl-info" },
          h("a", { href: `#/album/${album.id}`, class: "album-title" }, album.title),
          album.artistId ? h("a", { href: `#/artist/${album.artistId}`, class: "album-artist" }, album.artist) : h("span", { class: "album-artist" }, album.artist),
          scoreBadge(album),
          h("div", { class: "tl-actions" },
            h("a", { href: `#/year/${year}/${encodeURIComponent(genre)}`, class: "zoom-link" }, `Top ${isListenYear(tl, year) ? 20 : 10} →`),
            Store.has(album.id) ? ratingBadge(Store.get(album.id)) : h("button", { class: "btn small secondary", onclick: () => openLog(logAlbum) }, "+ Log")))));
  });

  const track = h("ol", { class: "timeline", tabindex: "0", "aria-label": "Timeline of best albums by year" }, items);
  const isHorizontal = () => track.scrollWidth > track.clientWidth + 1;
  const scrollByCards = dir => track.scrollBy({ left: dir * track.clientWidth * 0.8, behavior: "smooth" });

  // On desktop, let an ordinary mouse wheel move the timeline sideways,
  // until it reaches either end (then the page scrolls as usual).
  track.addEventListener("wheel", e => {
    if (!isHorizontal() || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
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

async function yearPage(yearParam, genreParam, t) {
  const year = Number(yearParam);
  showLoading(`Loading ${year}…`);
  const [tl, data] = await Promise.all([Charts.getTimeline(), Charts.getYear(year)]);
  if (t !== token) return;
  if (!tl) return chartsNotBuilt();

  const genre = tl.genres.includes(genreParam) ? genreParam : "all";
  const ids = data?.lists[genre] || [];
  // Rank within the year, then show in release order as asked.
  const ranked = ids.map((id, i) => ({ ...data.albums[id], rank: i + 1 }));
  const chronological = ranked.slice().sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.rank - b.rank);
  document.getElementById("decade-select").value = String(Math.floor(year / 10) * 10);

  const allYears = Object.keys(tl.years).map(Number).sort((a, b) => a - b);
  const prev = allYears.filter(y => y < year).pop();
  const next = allYears.find(y => y > year);
  const g = encodeURIComponent(genre);

  app.replaceChildren(
    h("p", { class: "crumbs" },
      h("a", { href: `#/charts/${Math.floor(year / 10) * 10}/${g}` }, `← The ${Math.floor(year / 10) * 10}s`),
      h("span", { class: "year-nav" },
        prev ? h("a", { href: `#/year/${prev}/${g}` }, `‹ ${prev}`) : null,
        next ? h("a", { href: `#/year/${next}/${g}` }, `${next} ›`) : null)),
    h("h1", null, `Top ${isListenYear(tl, year) ? 20 : 10} albums of ${year}${genre === "all" ? "" : `: ${genreLabel(genre)}`}`),
    chartNote(tl, [year]),
    chartFilters(tl, { year, genre }),
    h("p", { class: "muted" }, "Shown in release order. The # is each album's rank for the year."),
    chronological.length
      ? h("ol", { class: "year-list" }, chronological.map(album => {
          const logAlbum = { id: album.id, title: album.title, artist: album.artist, artistId: album.artistId, year: String(year) };
          const mine = Store.get(album.id);
          return h("li", { class: "year-row" },
            h("span", { class: "rank", title: `Ranked #${album.rank} for ${year}` }, `#${album.rank}`),
            spotifyCover(album),
            h("div", { class: "year-row-info" },
              h("a", { href: `#/album/${album.id}`, class: "album-title" }, album.title),
              album.artistId ? h("a", { href: `#/artist/${album.artistId}`, class: "album-artist" }, album.artist) : h("span", { class: "album-artist" }, album.artist),
              h("span", { class: "album-meta" }, [formatDate(album.date.length === 10 ? album.date : "") || album.date, album.genres.join(", ")].filter(Boolean).join(" · ")),
              h("div", { class: "album-actions" },
                scoreBadge(album),
                mine ? ratingBadge(mine) : null,
                h("button", { class: "btn small" + (mine ? " secondary" : ""), onclick: () => openLog(logAlbum) }, mine ? "Edit" : "+ Log"))));
        }))
      : h("p", { class: "empty" }, `No rated ${genre === "all" ? "" : genreLabel(genre) + " "}albums for ${year}.`),
  );
}
