// ---------- Helpers ----------

// Build DOM elements without innerHTML (all text is escaped automatically).
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

const app = document.getElementById("app");
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD
const yearOf = date => (date || "").slice(0, 4) || null;

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function average(nums) {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

function initials(text) {
  return (text || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
}

// Turn a MusicBrainz release group into the album shape the app uses.
function toAlbum(rg, artist) {
  const credit = rg["artist-credit"];
  return {
    id: rg.id,
    title: rg.title,
    artist: credit ? credit.map(c => c.name + (c.joinphrase || "")).join("") : artist?.name,
    artistId: credit?.[0]?.artist?.id || artist?.id || null,
    year: yearOf(rg["first-release-date"]),
    date: rg["first-release-date"] || "",
    type: [rg["primary-type"], ...(rg["secondary-types"] || [])].filter(Boolean).join(" · "),
    isStudio: rg["primary-type"] === "Album" && !(rg["secondary-types"] || []).length,
  };
}

function cover(id, title, size = 250) {
  const wrap = h("div", { class: "cover" }, h("div", { class: "cover-ph", "aria-hidden": "true" }, initials(title)));
  const img = h("img", { src: API.coverUrl(id, size), alt: `Cover of ${title}`, loading: "lazy" });
  img.addEventListener("load", () => wrap.classList.add("loaded"));
  img.addEventListener("error", () => img.remove());
  wrap.append(img);
  return wrap;
}

function ratingBadge(entry) {
  if (!entry) return null;
  return entry.rating != null
    ? h("span", { class: "badge rating", title: "Your rating" }, `${entry.rating}/10`)
    : h("span", { class: "badge", title: "Listened, not rated" }, "✓ Listened");
}

function albumCard(album, { showArtist = true, showReview = false } = {}) {
  const entry = Store.get(album.id);
  return h("article", { class: "album-card" + (entry ? " logged" : "") },
    h("a", { href: `#/album/${album.id}`, class: "cover-link" }, cover(album.id, album.title)),
    h("div", { class: "album-info" },
      h("a", { href: `#/album/${album.id}`, class: "album-title" }, album.title),
      showArtist && album.artist
        ? (album.artistId
          ? h("a", { href: `#/artist/${album.artistId}`, class: "album-artist" }, album.artist)
          : h("span", { class: "album-artist" }, album.artist))
        : null,
      h("div", { class: "album-meta" }, [album.year || "—", album.type && !album.isStudio ? album.type : null].filter(Boolean).join(" · ")),
      showReview && entry?.review ? h("p", { class: "review-snippet" }, entry.review) : null,
      h("div", { class: "album-actions" },
        ratingBadge(entry),
        h("button", { class: "btn small" + (entry ? " secondary" : ""), onclick: () => openLog(album) }, entry ? "Edit" : "+ Log"),
      ),
    ),
  );
}

function showLoading(text = "Loading…") {
  app.replaceChildren(h("p", { class: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), text));
}

function showError(err) {
  app.replaceChildren(h("div", { class: "status error" },
    h("p", null, "Couldn't load that from MusicBrainz. ", h("span", { class: "muted" }, `(${err.message})`)),
    h("p", { class: "muted" }, "MusicBrainz limits how often it can be asked for data and is refusing requests right now. Wait a minute, then try again. Pages you have already opened will still load."),
    h("button", { class: "btn", onclick: () => render() }, "Try again"),
  ));
}

// ---------- Router ----------

let token = 0;
let showAllReleases = false;
let lastRoute = "";
let keepScrollOnce = false; // set just before a route change that should keep the scroll position

async function render({ keepScroll = false } = {}) {
  const t = ++token;
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const [page, a, b] = parts;
  const routeKey = location.hash;
  const y = window.scrollY;
  const keep = keepScroll || keepScrollOnce;
  keepScrollOnce = false;

  document.body.classList.toggle("is-home", !page || (page === "search" && !b));
  document.querySelectorAll(".nav-link").forEach(l => l.classList.toggle("active", page === "me"));
  if (page !== "charts" && page !== "year") document.getElementById("decade-select").value = "";

  try {
    if (page === "search") await searchPage(a, b || "", t);
    else if (page === "artist" && a) await artistPage(a, t);
    else if (page === "album" && a) await albumPage(a, t, b);
    else if (page === "charts") await chartsPage(a || "all", b || "all", t);
    else if (page === "year" && a) await yearPage(a, b || "all", t);
    else if (page === "me") mePage();
    else homePage();
  } catch (err) {
    if (t === token) showError(err);
    console.error(err);
  }

  if (t !== token) return;
  if (keep) window.scrollTo(0, y);
  else if (routeKey !== lastRoute) window.scrollTo(0, 0);
  lastRoute = routeKey;
}

window.addEventListener("hashchange", () => render());

document.getElementById("decade-select").addEventListener("change", e => {
  if (e.target.value) location.hash = `#/charts/${e.target.value}/all`;
});

// ---------- Search form ----------

const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");

searchForm.addEventListener("submit", e => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (q) location.hash = `#/search/all/${encodeURIComponent(q)}`;
});

// ---------- Pages ----------

function homePage() {
  const entries = Store.all().sort((x, y) => (y.listenedOn + y.updatedAt).localeCompare(x.listenedOn + x.updatedAt));
  const decades = [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
  const genres = ["rock", "jazz", "hip hop", "electronic", "soul", "folk", "metal", "pop", "punk", "country"];
  const cap = s => s.replace(/\b\w/g, c => c.toUpperCase());

  const collage = h("div", { class: "hero-collage", "aria-hidden": "true" });
  Charts.getTimeline().then(tl => {
    if (!tl || !collage.isConnected) return;
    const ids = [...new Set(Object.values(tl.years).map(y => y.all).filter(Boolean))]
      .map(id => tl.albums[id]).filter(Boolean)
      .sort((a, b) => (b.honors?.length || 0) - (a.honors?.length || 0) || (b.score || 0) - (a.score || 0))
      .slice(0, 48);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    collage.replaceChildren(...ids.map(a => cover(a.id, a.title, 250)));
    pickLoop(collage);
  }).catch(() => {});

  app.replaceChildren(
    h("section", { class: "hero home-hero" },
      collage,
      h("div", { class: "hero-shade", "aria-hidden": "true" }),
      h("div", { class: "hero-content" },
      h("h1", null, "Browse and discover new music."),
      h("p", { class: "lede" }, "The best albums of every year, decade by decade and genre by genre, with a preview and one tap to listen. Keep track of everything you've listened to along the way."),
      h("div", { class: "hero-actions" },
        h("button", { type: "button", class: "btn", onclick: () => {
          window.scrollTo({ top: 0, behavior: "smooth" });
          searchInput.focus({ preventScroll: true });
          searchInput.placeholder = "Search for an album to log…";
        } }, "+ Log an album"),
        yearPicker())),
    ),
    h("section", { class: "home-pillars" },
      h("div", { class: "pillar" },
        h("h2", null, "Browse by decade"),
        h("p", { class: "muted" }, "Pick a decade and walk through it year by year."),
        h("div", { class: "chip-row" }, decades.map(d => h("a", { class: "chip", href: `#/charts/${d}/all` }, `${String(d).slice(2)}s`)))),
      h("div", { class: "pillar" },
        h("h2", null, "Discover by genre"),
        h("p", { class: "muted" }, "Follow one genre from its beginnings to now."),
        h("div", { class: "chip-row" }, genres.map(g => h("a", { class: "chip", href: `#/charts/all/${encodeURIComponent(g)}` }, cap(g))))),
    ),
    howToSection(),
    h("section", { class: "home-log" },
      h("div", { class: "section-head" },
        h("h2", null, "Your listening"),
        entries.length ? h("a", { href: "#/me" }, `See all ${entries.length} →`) : null),
      entries.length
        ? h("div", { class: "album-grid" }, entries.slice(0, 12).map(e => albumCard(e)))
        : h("p", { class: "empty" }, "Nothing logged yet. Hit “+ Log” on any album to start keeping track."),
    ),
  );
}

// "Pick a year": a small popover with a row of decades and that decade's years.
// It lives on <body> so the hero's overflow doesn't clip it.
function yearPicker() {
  const now = new Date().getFullYear();
  const decades = []; for (let d = 1950; d <= now; d += 10) decades.push(d);
  let pop = null;
  const btn = h("button", { type: "button", class: "btn secondary", "aria-haspopup": "dialog", "aria-expanded": "false",
    onclick: e => { e.stopPropagation(); pop ? close() : open(); } }, "Pick a year ▾");
  const close = () => {
    pop?.remove(); pop = null; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside); document.removeEventListener("keydown", esc); window.removeEventListener("resize", close);
  };
  const outside = e => { if (pop && !pop.contains(e.target)) close(); };
  const esc = e => { if (e.key === "Escape") { close(); btn.focus(); } };
  function open() {
    const tabs = h("div", { class: "yp-decades" });
    const grid = h("div", { class: "yp-years" });
    const show = d => {
      [...tabs.children].forEach(t => t.classList.toggle("on", +t.dataset.d === d));
      grid.replaceChildren(...Array.from({ length: 10 }, (_, i) => d + i).map(y => y > now
        ? h("span", { class: "yp-year off" }, String(y))
        : h("a", { class: "yp-year", href: `#/year/${y}/all`, onclick: close }, String(y))));
    };
    decades.forEach(d => tabs.append(h("button", { type: "button", "data-d": d, onclick: e => { e.stopPropagation(); show(d); } }, `${String(d).slice(2)}s`)));
    pop = h("div", { class: "year-pop", role: "dialog", "aria-label": "Pick a year" }, tabs, grid);
    document.body.append(pop);
    show(1970);
    const r = btn.getBoundingClientRect();
    const left = Math.min(r.left + scrollX, scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12);
    pop.style.left = `${Math.max(12, left)}px`;
    pop.style.top = `${r.bottom + scrollY + 8}px`;
    btn.setAttribute("aria-expanded", "true");
    setTimeout(() => { document.addEventListener("click", outside); document.addEventListener("keydown", esc); window.addEventListener("resize", close); });
    addEventListener("hashchange", close, { once: true });
  }
  return btn;
}

// Every few seconds one cover in the collage nudges up a little from the row,
// like a finger lifting a record in a crate, then settles back. It stays under
// the dark fade, so you only see it if you're looking. Stops when you leave.
function pickLoop(collage) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const hero = collage.parentElement;
  const recent = [];
  const pick = () => {
    if (!collage.isConnected) return clearInterval(timer);
    if (document.hidden) return;
    const box = hero.getBoundingClientRect();
    const narrow = box.width < 700;
    const choices = [...collage.querySelectorAll(".cover.loaded")].filter(c => {
      const r = c.getBoundingClientRect();
      return !recent.includes(c) && r.left > box.left + box.width * (narrow ? 0.1 : 0.38) && r.right < box.right + r.width * 0.3
        && r.top > box.top - r.height * 0.2 && r.bottom < box.bottom + r.height * 0.2;
    });
    if (!choices.length) return;
    const c = choices[Math.floor(Math.random() * choices.length)];
    recent.push(c); if (recent.length > 8) recent.shift();
    c.style.setProperty("--tilt", `${(Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 1.5)}deg`);
    c.classList.add("nudge");
    setTimeout(() => c.classList.remove("nudge"), 2600);
  };
  const timer = setInterval(pick, 3800);
  setTimeout(pick, 1200);
}

// "Learn how it works": a four-step walkthrough you can flick between examples.
const HOWTO_EXAMPLES = [
  { tab: "60s jazz", decade: 1960, genre: "jazz", genreLabel: "Jazz", year: 1965, id: "77cf47ba-58cd-3f3d-a5f9-79bf89860421",
    title: "A Love Supreme", artist: "John Coltrane", score: 83, honors: ["National Recording Registry", "Grammy Hall of Fame"] },
  { tab: "90s hip hop", decade: 1990, genre: "hip hop", genreLabel: "Hip Hop", year: 1994, id: "28298e2c-4d70-3eed-a0f5-a3280c662b3d",
    title: "Illmatic", artist: "Nas", score: 90, honors: ["National Recording Registry", "Rolling Stone's 500 Greatest Albums"] },
  { tab: "70s punk", decade: 1970, genre: "punk", genreLabel: "Punk", year: 1976, id: "7de1e321-4a53-3feb-b83e-f1dab88bf952",
    title: "Ramones", artist: "Ramones", score: 90, honors: ["National Recording Registry", "1001 Albums You Must Hear Before You Die"] },
];

function howToSection() {
  const body = h("div", { class: "howto-body", role: "tabpanel" });
  const tabs = HOWTO_EXAMPLES.map((ex, i) => h("button", { type: "button", role: "tab", class: "chip", "aria-selected": String(i === 0),
    onclick: () => show(i) }, ex.tab));

  function show(i) {
    const ex = HOWTO_EXAMPLES[i];
    tabs.forEach((t, j) => t.setAttribute("aria-selected", String(i === j)));
    const decadeLabel = `${String(ex.decade).slice(2)}s`;
    const step = (n, title, text, mock) => h("li", { class: "howto-step" },
      h("div", { class: "howto-mock", "aria-hidden": "true" }, mock),
      h("h3", null, h("span", { class: "step-n" }, n), title),
      h("p", { class: "muted" }, text));
    body.replaceChildren(
      h("ol", { class: "howto-steps" },
        step(1, "Pick a decade and a genre", `Choose the ${decadeLabel} and ${ex.genreLabel} to see the best ${ex.genre} album of every year.`,
          h("div", { class: "chip-row" },
            h("span", { class: "chip on" }, decadeLabel), h("span", { class: "chip on" }, ex.genreLabel), h("span", { class: "chip" }, "Rock"))),
        step(2, "Choose a year", `Flick along the timeline and stop at ${ex.year}.`,
          h("div", { class: "mock-tl" }, h("span", { class: "mock-year" }, ex.year),
            h("div", { class: "mock-album" }, cover(ex.id, ex.title, 250),
              h("div", null, h("strong", null, ex.title), h("span", { class: "muted" }, ex.artist))))),
        step(3, "Tap ⓘ to learn about it", "See its honours, critic and chart scores, and where it ranks. The story behind each album is coming soon.",
          h("div", { class: "mock-about" },
            h("div", { class: "mock-about-head" }, h("strong", null, ex.title), h("span", { class: "mock-i" }, "i")),
            h("span", { class: "badge score" }, `Score ${ex.score}`),
            ex.honors.map(x => h("span", { class: "badge honor" }, x)))),
        step(4, "Listen, then log it", "Play a 15-second preview, open it in Spotify, and log it once you've listened.",
          h("div", { class: "mock-buttons" },
            h("span", { class: "btn small secondary" }, "▶ 15s"), h("span", { class: "btn small spotify-btn" }, "Spotify ↗"),
            h("span", { class: "btn small" }, "+ Log"))),
      ),
      h("div", { class: "hero-actions" },
        h("a", { class: "btn", href: `#/charts/${ex.decade}/${encodeURIComponent(ex.genre)}` }, `Try it: ${ex.tab} →`),
        h("a", { class: "btn secondary", href: `#/album/${ex.id}/${ex.year}` }, `Open ${ex.title}`)),
    );
  }
  show(0);

  return h("section", { class: "howto" },
    h("div", { class: "section-head" },
      h("div", null, h("h2", null, "Where to start"), h("p", { class: "muted" }, "Three ways in. Pick one and follow it from decade to album.")),
      h("div", { class: "chip-row", role: "tablist", "aria-label": "Examples" }, tabs)),
    body);
}

async function searchPage(type, q, t) {
  searchInput.value = q;
  if (!q) return homePage();

  showLoading(`Searching for “${q}”…`);
  const [artists, albums] = await Promise.all([
    API.searchArtists(q).catch(() => []),
    API.searchAlbums(q).catch(() => []),
  ]);
  if (t !== token) return;
  const logged = Store.all();
  const artistList = artists.slice(0, 6);
  app.replaceChildren(...[
    h("h1", null, `Results for “${q}”`),
    artistList.length || albums.length ? null : h("p", { class: "empty" }, "Nothing found. Check the spelling, or try just the artist or album name."),
    artistList.length
      ? h("section", { class: "search-section" },
          h("h2", null, "Artists"),
          h("ul", { class: "artist-list" }, artistList.map(ar => {
            const count = logged.filter(e => e.artistId === ar.id).length;
            const details = [ar.type, ar.country, ar.disambiguation].filter(Boolean).join(" · ");
            return h("li", null,
              h("a", { href: `#/artist/${ar.id}`, class: "artist-row" },
                h("span", { class: "artist-avatar", "aria-hidden": "true" }, initials(ar.name)),
                h("span", { class: "artist-text" },
                  h("strong", null, ar.name),
                  details ? h("span", { class: "muted" }, details) : null),
                count ? h("span", { class: "badge" }, `${count} logged`) : null));
          })))
      : null,
    albums.length
      ? h("section", { class: "search-section" },
          h("h2", null, "Albums"),
          h("div", { class: "album-grid" }, albums.map(rg => albumCard(toAlbum(rg)))))
      : null,
  ].filter(Boolean));
}

async function artistPage(id, t) {
  showLoading("Loading discography…");
  const [artist, groups] = await Promise.all([API.getArtist(id), API.getDiscography(id)]);
  if (t !== token) return;

  const albums = groups.map(rg => toAlbum(rg, artist)).sort((x, y) => (x.date || "9999").localeCompare(y.date || "9999"));
  const studio = albums.filter(a => a.isStudio);
  const showAll = showAllReleases || !studio.length;
  const shown = showAll ? albums : studio;

  const heard = shown.filter(a => Store.has(a.id)).length;
  const pct = shown.length ? Math.round((heard / shown.length) * 100) : 0;
  const myRatings = Store.all().filter(e => e.artistId === id && e.rating != null).map(e => e.rating);
  const avg = average(myRatings);
  const noun = showAll ? "releases" : "studio albums";

  const span = artist["life-span"] || {};
  const years = span.begin ? `${yearOf(span.begin)}–${span.ended ? yearOf(span.end) || "?" : "present"}` : null;
  const details = [artist.type, artist.country, years, artist.disambiguation].filter(Boolean).join(" · ");

  app.replaceChildren(
    h("section", { class: "artist-header" },
      h("h1", null, artist.name),
      details ? h("p", { class: "muted" }, details) : null,
      h("div", { class: "progress-block" },
        h("div", { class: "progress-text" },
          h("strong", null, `You've heard ${heard} of ${shown.length} ${noun}`),
          h("span", { class: "muted" }, ` (${pct}%)`),
          avg != null ? h("span", { class: "muted" }, ` · your average ${avg.toFixed(1)}/10`) : null),
        h("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) },
          h("div", { class: "progress-fill", style: `width:${pct}%` }))),
    ),
    h("div", { class: "section-head" },
      h("h2", null, "Discography"),
      studio.length && studio.length !== albums.length
        ? h("div", { class: "toggle" },
            h("button", { class: !showAll ? "active" : "", onclick: () => { showAllReleases = false; render({ keepScroll: true }); } }, `Studio albums (${studio.length})`),
            h("button", { class: showAll ? "active" : "", onclick: () => { showAllReleases = true; render({ keepScroll: true }); } }, `Everything (${albums.length})`))
        : null),
    shown.length
      ? h("div", { class: "album-grid" }, shown.map(a => albumCard(a, { showArtist: false })))
      : h("p", { class: "empty" }, "MusicBrainz doesn't list any albums for this artist."),
  );
}

async function albumPage(id, t, yearParam) {
  showLoading("Loading album…");
  // Albums opened from the charts carry their year, so the page can show
  // straight away from our own chart data; only the tracklist comes from
  // MusicBrainz, which can be slow (about one request a second).
  const year = /^\d{4}$/.test(yearParam || "") ? Number(yearParam) : null;
  let chart = null, rank = null, topN = null;
  if (year) {
    const data = await Charts.getYear(year).catch(() => null);
    if (t !== token) return;
    chart = data?.albums?.[id] || null;
    if (chart) { rank = data.lists.all.indexOf(id) + 1 || null; topN = data.topN; }
  }

  let rg = null, firstRelease = null;
  const loadMb = async () => {
    try {
      ({ rg, release: firstRelease } = await API.getAlbumWithTracks(id));
    } catch {
      rg = await API.getAlbum(id);
    }
  };
  if (!chart) {
    await loadMb();
    if (t !== token) return;
  }
  const album = chart
    ? { id, title: chart.title, artist: chart.artist, artistId: chart.artistId, year: String(year), date: chart.date || "", type: "Album", isStudio: true }
    : toAlbum(rg);
  const entry = Store.get(id);

  const tracks = h("section", { class: "tracklist" }, h("h2", null, "Tracklist"), h("p", { class: "muted" }, "Loading tracks from MusicBrainz…"));

  app.replaceChildren(
    h("section", { class: "album-header" },
      cover(id, album.title, 500),
      h("div", { class: "album-header-info" },
        h("p", { class: "muted eyebrow" }, album.type || "Album"),
        h("h1", null, album.title),
        album.artistId ? h("a", { href: `#/artist/${album.artistId}`, class: "album-header-artist" }, album.artist) : h("p", null, album.artist),
        h("p", { class: "muted" }, album.date ? formatDate(album.date.length === 10 ? album.date : null) || album.year : "Release date unknown"),
        h("div", { class: "album-header-actions" },
          Preview.button(album),
          spotifyButton(album),
          entry ? null : h("button", { class: "btn small", onclick: () => openLog(album) }, "+ Log this album")),
        entry
          ? h("div", { class: "my-log" },
              h("div", { class: "my-log-top" },
                entry.rating != null ? h("span", { class: "big-rating" }, entry.rating, h("small", null, "/10")) : h("span", { class: "badge" }, "✓ Listened"),
                h("span", { class: "muted" }, `Listened ${formatDate(entry.listenedOn)}`)),
              entry.review ? h("p", { class: "my-review" }, entry.review) : null,
              h("button", { class: "btn secondary", onclick: () => openLog(album) }, "Edit log"))
          : null,
      ),
    ),
    tracks,
    chart ? albumChartSection(chart, year, rank, topN) : null,
  );

  // Tracklist: the earliest official release in this release group.
  const showTracks = async () => {
    tracks.replaceChildren(h("h2", null, "Tracklist"), h("p", { class: "muted" }, "Loading tracks from MusicBrainz…"));
    try {
      // One request, no slower fallback: if MusicBrainz is busy, say so and offer a retry.
      if (!rg) ({ rg, release: firstRelease } = await API.getAlbumWithTracks(id, { tries: 1 }));
      if (t !== token) return;
      const releases = (rg.releases || []).slice().sort((x, y) =>
        ((x.status === "Official" ? "0" : "1") + (x.date || "9999")).localeCompare((y.status === "Official" ? "0" : "1") + (y.date || "9999")));
      if (!releases.length) throw new Error("no releases");
      const release = firstRelease || await API.getRelease(releases[0].id);
      if (t !== token) return;
      const media = release.media || [];
      const multi = media.length > 1;
      const fmt = ms => ms ? `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}` : "";
      tracks.replaceChildren(h("h2", null, "Tracklist"),
        ...media.flatMap((m, i) => [
          multi ? h("h3", null, `${m.format || "Disc"} ${i + 1}`) : null,
          h("ol", null, (m.tracks || []).map((tr, j) =>
            h("li", null, h("span", { class: "track-title" }, tr.title), h("span", { class: "track-end" }, h("span", { class: "muted" }, fmt(tr.length)), Preview.trackButton(album, tr.title, i + 1, j + 1))))),
        ]).filter(Boolean));
    } catch {
      if (t !== token) return;
      rg = null; firstRelease = null;
      tracks.replaceChildren(h("h2", null, "Tracklist"),
        h("p", { class: "muted" }, "Couldn't load the tracklist: MusicBrainz is busy or unreachable. ",
          h("button", { type: "button", class: "btn small secondary", onclick: showTracks }, "Try again")));
    }
  };
  showTracks();
}

let meFilter = "";
let meSort = "recent";

function mePage() {
  const entries = Store.all();
  const rated = entries.filter(e => e.rating != null).map(e => e.rating);
  const avg = average(rated);
  const artistCount = new Set(entries.map(e => e.artistId || e.artist)).size;

  const grid = h("div", { class: "album-grid" });
  const empty = h("p", { class: "empty" });

  function fill() {
    const q = meFilter.toLowerCase();
    const sorters = {
      recent: (x, y) => (y.listenedOn + y.updatedAt).localeCompare(x.listenedOn + x.updatedAt),
      high: (x, y) => (y.rating ?? -1) - (x.rating ?? -1),
      low: (x, y) => (x.rating ?? 11) - (y.rating ?? 11),
      artist: (x, y) => x.artist.localeCompare(y.artist) || (x.year || "").localeCompare(y.year || ""),
      year: (x, y) => (y.year || "").localeCompare(x.year || ""),
    };
    const list = entries
      .filter(e => !q || e.title.toLowerCase().includes(q) || e.artist.toLowerCase().includes(q))
      .sort(sorters[meSort]);
    grid.replaceChildren(...list.map(e => albumCard(e, { showReview: true })));
    empty.textContent = entries.length ? "Nothing matches that filter." : "Your listenography is empty. Search for an artist to start logging.";
    empty.hidden = list.length > 0;
  }

  const fileInput = h("input", { type: "file", accept: "application/json,.json", hidden: true, onchange: async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const n = Store.importJson(await file.text());
      alert(`Imported ${n} album${n === 1 ? "" : "s"}.`);
      render();
    } catch (err) {
      alert(`Import failed: ${err.message}`);
    }
  } });

  function exportLog() {
    const blob = new Blob([Store.exportJson()], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `listenography-${today()}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  app.replaceChildren(
    h("div", { class: "section-head" },
      h("div", null,
        h("h1", null, "My listenography"),
        h("p", { class: "muted" },
          `${entries.length} album${entries.length === 1 ? "" : "s"} · ${artistCount} artist${artistCount === 1 ? "" : "s"}`,
          avg != null ? ` · average rating ${avg.toFixed(1)}/10` : "")),
      h("div", { class: "row-actions" },
        h("button", { class: "btn secondary small", onclick: exportLog, disabled: !entries.length }, "Export"),
        h("button", { class: "btn secondary small", onclick: () => fileInput.click() }, "Import"),
        fileInput)),
    entries.length
      ? h("div", { class: "controls" },
          h("input", { type: "search", placeholder: "Filter by album or artist…", value: meFilter, "aria-label": "Filter", oninput: e => { meFilter = e.target.value; fill(); } }),
          (() => {
            const sel = h("select", { "aria-label": "Sort", onchange: e => { meSort = e.target.value; fill(); } },
              [["recent", "Recently listened"], ["high", "Highest rated"], ["low", "Lowest rated"], ["artist", "Artist A–Z"], ["year", "Release year (newest)"]]
                .map(([v, label]) => h("option", { value: v }, label)));
            sel.value = meSort;
            return sel;
          })())
      : null,
    grid,
    empty,
  );
  fill();
}

// ---------- Log dialog ----------

const dialog = document.getElementById("log-dialog");
const logForm = document.getElementById("log-form");
const ratingOptions = document.getElementById("rating-options");
let logTarget = null;

ratingOptions.append(
  ...[["", "–"], ...Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1)])].map(([value, label]) =>
    h("label", { class: "rating-option", title: value ? `${value}/10` : "No rating" },
      h("input", { type: "radio", name: "rating", value }),
      h("span", null, label))),
);

function openLog(album) {
  logTarget = album;
  const entry = Store.get(album.id);
  document.getElementById("log-title").textContent = album.title;
  document.getElementById("log-artist").textContent = [album.artist, album.year].filter(Boolean).join(" · ");
  document.getElementById("log-cover").replaceChildren(cover(album.id, album.title));
  const rating = entry?.rating != null ? String(entry.rating) : "";
  logForm.querySelector(`input[name=rating][value="${rating}"]`).checked = true;
  logForm.listenedOn.value = entry?.listenedOn || today();
  logForm.review.value = entry?.review || "";
  document.getElementById("log-remove").hidden = !entry;
  dialog.showModal();
}

logForm.addEventListener("submit", () => {
  const fd = new FormData(logForm);
  const { id, title, artist, artistId, year } = logTarget;
  Store.save({ id, title, artist, artistId, year, rating: fd.get("rating"), listenedOn: fd.get("listenedOn"), review: fd.get("review").trim() });
  render({ keepScroll: true });
});

document.getElementById("log-cancel").addEventListener("click", () => dialog.close());

document.getElementById("log-remove").addEventListener("click", () => {
  if (!confirm(`Remove “${logTarget.title}” from your listenography?`)) return;
  Store.remove(logTarget.id);
  dialog.close();
  render({ keepScroll: true });
});

render();
