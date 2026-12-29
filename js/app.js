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
// A small chevron for dropdown buttons (CSS draws it; flips up when open).
const caret = () => h("span", { class: "caret", "aria-hidden": "true" });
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

// How long a cover on screen waits for the Cover Art Archive before asking Deezer.
const COVER_WAIT_MS = 1500;
const coverWatch = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { coverWatch.unobserve(e.target); e.target._onScreen?.(); }
}, { rootMargin: "200px" }) : null;

function cover(id, title, size = 250, artist = null) {
  const wrap = h("div", { class: "cover" }, h("div", { class: "cover-ph", "aria-hidden": "true" }, initials(title)));
  // Big covers start from the 250px image (usually already cached from the charts),
  // then swap to the sharper one once it has downloaded.
  const img = h("img", { src: API.coverUrl(id, Math.min(size, 250)), alt: `Cover of ${title}`, loading: size > 250 ? "eager" : "lazy" });
  let fellBack = false;
  // Slow or missing on the Cover Art Archive: Deezer's cover of the same album.
  const fallback = () => {
    if (fellBack || wrap.classList.contains("loaded") || !artist || typeof Preview === "undefined") return;
    fellBack = true;
    Preview.coverFor({ id, title, artist }).then(found => {
      if (!found || wrap.classList.contains("loaded")) return;
      const alt = new Image();
      alt.onload = () => {
        if (wrap.classList.contains("loaded")) return;
        img.src = alt.src; if (!img.isConnected) wrap.append(img); wrap.classList.add("loaded");
      };
      alt.src = size > 250 ? found.big : found.small;
    });
  };
  img.addEventListener("load", () => wrap.classList.add("loaded"));
  img.addEventListener("error", () => { if (!wrap.classList.contains("loaded")) { img.remove(); fallback(); } });
  wrap.append(img);
  if (artist) {
    const start = () => setTimeout(fallback, COVER_WAIT_MS);
    if (coverWatch) { wrap._onScreen = start; coverWatch.observe(wrap); } else start();
  }
  if (size > 250) {
    const hi = new Image();
    hi.onload = () => { img.src = hi.src; wrap.classList.add("loaded"); };
    hi.src = API.coverUrl(id, size);
  }
  return wrap;
}

// A soft, rounded heart (the font's ♥ is too pointy). Filled, or outlined when empty.
const HEART_D = "M12 20.6c-.45 0-.9-.16-1.25-.46C6.1 16.3 2.8 13.4 2.8 9.4 2.8 6.6 5 4.4 7.7 4.4c1.75 0 3.3.9 4.3 2.3 1-1.4 2.55-2.3 4.3-2.3 2.7 0 4.9 2.2 4.9 5 0 4-3.3 6.9-7.95 10.74-.35.3-.8.46-1.25.46z";
const ROUND_HEART = `<svg viewBox="0 0 24 24" width="1em" height="1em"><path fill="currentColor" d="${HEART_D}"/></svg>`;
const EMPTY_HEART = `<svg viewBox="0 0 24 24" width="1em" height="1em"><path fill="none" stroke="currentColor" stroke-width="1.8" d="${HEART_D}"/></svg>`;
// fill: 1 (or true) whole, 0.5 half (outline with its left half filled), 0 (or false) empty.
// A soft drawn star: outlined when off, filled gold when on (by CSS).
const STAR_SVG = `<svg class="star-svg" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path d="M12 3.2l2.6 5.3 5.85.85-4.23 4.12 1 5.83L12 16.55l-5.22 2.75 1-5.83L3.55 9.35l5.85-.85z"/></svg>`;
const starIcon = () => Object.assign(h("span", { class: "star-ico" }), { innerHTML: STAR_SVG });
const heart = (fill = true) => {
  const f = fill === true ? 1 : fill === false ? 0 : fill;
  if (f === 0.5) return Object.assign(h("span", { class: "rh rh-half" }), { innerHTML: EMPTY_HEART + `<span class="rh-fill">${ROUND_HEART}</span>` });
  return Object.assign(h("span", { class: "rh" }), { innerHTML: f >= 1 ? ROUND_HEART : EMPTY_HEART });
};
const hearts = n => Array.from({ length: 5 }, (_, i) => heart(n >= i + 1 ? 1 : n >= i + 0.5 ? 0.5 : 0));
const heartText = n => `${n} of 5 hearts`;

function ratingBadge(entry) {
  if (!entry) return null;
  // The favourite star sits on its own beside the hearts,
  // so it doesn't read as a sixth heart.
  const star = entry.starred ? h("span", { class: "fav-chip", title: "Favourite album", "aria-label": "Favourite album" }, starIcon()) : null;
  const main = entry.rating != null
    ? h("span", { class: "badge hearts", title: heartText(entry.rating) }, h("span", { class: "heart-row" }, hearts(entry.rating)))
    : null;
  if (!main) return star;
  return star ? h("span", { class: "badge-pair" }, star, main) : main;
}

function starButton(album, onChange) {
  const on = !!Store.get(album.id)?.starred;
  return h("button", { type: "button", class: "star-btn" + (on ? " on" : ""), "aria-pressed": String(on), title: "Favourite album",
    onclick: e => { const now = Store.toggleStar(album); e.currentTarget.classList.toggle("on", now); e.currentTarget.setAttribute("aria-pressed", String(now)); onChange?.(); } },
    starIcon());
}

// With a year, an album in our charts opens straight away from our own data.
const albumHref = album => `#/album/${album.id}${/^\d{4}$/.test(String(album.year || "")) ? "/" + album.year : ""}`;

function albumCard(album, { showArtist = true, showReview = false } = {}) {
  const entry = Store.get(album.id);
  return h("article", { class: "album-card" + (entry ? " logged" : "") },
    h("a", { href: albumHref(album), class: "cover-link" }, cover(album.id, album.title, 250, album.artist)),
    h("div", { class: "album-info" },
      h("a", { href: albumHref(album), class: "album-title" }, album.title),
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

// Back and Forward return to where you were on a page; a link opens a page at
// the top. Each history entry gets a key the first time it's shown; an entry
// that already has one was reached with Back or Forward.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
const SPOTS_KEY = "scrollSpots:v1";
let spots = {};
try { spots = JSON.parse(sessionStorage.getItem(SPOTS_KEY)) || {}; } catch { /* none */ }
let restoring = false, spotsTimer = 0;
addEventListener("scroll", () => {
  const k = history.state?.scrollKey;
  if (!k || restoring) return;
  spots[k] = window.scrollY;
  clearTimeout(spotsTimer);
  spotsTimer = setTimeout(() => { try { sessionStorage.setItem(SPOTS_KEY, JSON.stringify(spots)); } catch { /* full */ } }, 300);
}, { passive: true });
// Pages that build after their data arrives may not be tall enough yet: wait
// (up to 4s) until they are, then go to the spot.
function scrollToSpot(y, t) {
  const started = Date.now();
  const go = () => {
    if (t !== token) { restoring = false; return; }
    const room = document.documentElement.scrollHeight - window.innerHeight;
    if (room >= y - 2 || Date.now() - started > 4000) { window.scrollTo(0, Math.min(y, Math.max(0, room))); restoring = false; }
    else setTimeout(go, 100);
  };
  go();
}

async function render({ keepScroll = false } = {}) {
  const t = ++token;
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const [page, a, b] = parts;
  const routeKey = location.hash;
  const y = window.scrollY;
  const keep = keepScroll || keepScrollOnce;
  keepScrollOnce = false;
  const returning = !!history.state?.scrollKey;
  if (!returning) history.replaceState({ ...(history.state || {}), scrollKey: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}` }, "");
  const spot = returning && routeKey !== lastRoute ? spots[history.state.scrollKey] : null;
  restoring = spot != null;

  document.body.classList.toggle("is-home", !page || (page === "search" && !b));
  document.querySelectorAll(".nav-link").forEach(l => l.classList.toggle("active", page === "me"));
  if (page !== "charts" && page !== "year") setHeaderDecade("");

  try {
    if (page === "search") await searchPage(a, b || "", t);
    else if (page === "artist" && a) await artistPage(a, t);
    else if (page === "album" && a) await albumPage(a, t, b);
    else if (page === "charts") await chartsPage(a || "all", b || "all", t);
    else if (page === "year" && a) await yearPage(a, b || "all", t);
    else if (page === "alltime") await allTimePage(t);
    else if (page === "me") mePage();
    else if (page === "people") peoplePage();
    else if (page === "about") aboutPage();
    else if (page === "activity") await activityPage(a, t);
    else if (page === "friends") await friendsPage(t);
    else homePage();
  } catch (err) {
    if (t === token) showError(err);
    console.error(err);
  }

  if (t !== token) return;
  if (keep) window.scrollTo(0, y);
  else if (spot != null) scrollToSpot(spot, t);
  else if (routeKey !== lastRoute) window.scrollTo(0, 0);
  lastRoute = routeKey;
}

window.addEventListener("hashchange", () => render());

// Header "Decades" button: a small popover of decades instead of a native dropdown.
const headerDecadeBtn = document.getElementById("decade-select");
function setHeaderDecade(d) {
  headerDecadeBtn.replaceChildren(d && d !== "all" ? `${d}s` : d === "all" ? "All decades" : "Decades", caret());
  headerDecadeBtn.dataset.current = d || "";
}
attachDecadePopover(headerDecadeBtn, () => headerDecadeBtn.dataset.current, d => { location.hash = `#/charts/${d}/all`; });

// A small popover listing the decades, attached to any button. Lives on <body>
// so nothing clips it; closes on outside click, Escape, resize or navigation.
function attachDecadePopover(btn, getCurrent, onPick) {
  let pop = null;
  const close = () => {
    pop?.remove(); pop = null; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside); document.removeEventListener("keydown", esc); window.removeEventListener("resize", close);
  };
  const outside = e => { if (pop && !pop.contains(e.target) && e.target !== btn) close(); };
  const esc = e => { if (e.key === "Escape") { close(); btn.focus(); } };
  btn.addEventListener("click", e => {
    e.stopPropagation();
    if (pop) return close();
    const cur = getCurrent();
    const item = (value, label) => h("button", { type: "button", class: "dp-item" + (cur === value ? " on" : ""),
      onclick: () => { close(); onPick(value); } }, label);
    const decades = Charts.DECADES.slice().sort((a, b) => a - b);
    pop = h("div", { class: "year-pop decade-pop", role: "dialog", "aria-label": "Decades" },
      h("div", { class: "dp-grid" }, decades.map(d => item(String(d), `${String(d).slice(2)}s`))),
      item("all", "All decades"));
    pop.lastChild.classList.add("dp-all");
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const left = Math.min(r.left + scrollX, scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12);
    pop.style.left = `${Math.max(12, left)}px`;
    pop.style.top = `${r.bottom + scrollY + 8}px`;
    btn.setAttribute("aria-expanded", "true");
    setTimeout(() => { document.addEventListener("click", outside); document.addEventListener("keydown", esc); window.addEventListener("resize", close); });
    addEventListener("hashchange", close, { once: true });
  });
}

// ---------- Search form ----------

const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");

searchForm.addEventListener("submit", e => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (q) location.hash = `#/search/all/${encodeURIComponent(q)}`;
});

// ---------- Pages ----------

function focusSearchToLog() {
  window.scrollTo({ top: 0, behavior: "smooth" });
  searchInput.focus({ preventScroll: true });
  searchInput.placeholder = "Search for an album to log…";
}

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
    collage.replaceChildren(...ids.map(a => cover(a.id, a.title, 250, a.artist)));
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
        h("button", { type: "button", class: "btn", onclick: focusSearchToLog }, "+ Log an album"),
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
        // One row you swipe sideways: the latest 10, then a + to log another.
        ? h("div", { class: "album-row", tabindex: "0", "aria-label": "Your latest albums" },
            entries.slice(0, 10).map(e => albumCard(e)),
            h("button", { type: "button", class: "shelf-slot row-add", "aria-label": "Log an album", onclick: focusSearchToLog }, h("span", { "aria-hidden": "true" }, "+")))
        : h("div", { class: "shelf-empty" }, Array.from({ length: 6 }, () =>
            h("button", { type: "button", class: "shelf-slot", "aria-label": "Log an album", onclick: focusSearchToLog }, h("span", { "aria-hidden": "true" }, "+")))),
    ),
  );
}

// "Discover music": a small popover with a row of decades and that decade's years.
// It lives on <body> so the hero's overflow doesn't clip it.
function yearPicker() {
  const now = new Date().getFullYear();
  const decades = []; for (let d = 1950; d <= now; d += 10) decades.push(d);
  let pop = null;
  const btn = h("button", { type: "button", class: "btn secondary", "aria-haspopup": "dialog", "aria-expanded": "false",
    onclick: e => { e.stopPropagation(); pop ? close() : open(); } }, "Discover music", caret());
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

// A dropdown in the site's own style (the phone's built-in picker looks out of
// place): a button with the current choice, opening a small list under it.
function menuPicker(label, options, value, onChange) {
  let pop = null, current = value;
  const name = v => options.find(([k]) => k === v)?.[1] || "";
  const text = h("span", null, name(current));
  const btn = h("button", { type: "button", class: "btn secondary menu-btn", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": `${label}: ${name(current)}`,
    onclick: e => { e.stopPropagation(); pop ? close() : open(); } }, text, caret());
  const close = () => {
    pop?.remove(); pop = null; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside); document.removeEventListener("keydown", keys); window.removeEventListener("resize", close);
  };
  const outside = e => { if (pop && !pop.contains(e.target)) close(); };
  const keys = e => {
    if (e.key === "Escape") { close(); btn.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...pop.querySelectorAll("button")], i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };
  function open() {
    pop = h("div", { class: "menu-pop", role: "listbox", "aria-label": label },
      options.map(([k, l]) => h("button", { type: "button", role: "option", class: "menu-item" + (k === current ? " on" : ""), "aria-selected": String(k === current),
        onclick: e => { e.stopPropagation(); current = k; text.textContent = l; btn.setAttribute("aria-label", `${label}: ${l}`); close(); btn.focus(); onChange(k); } },
        h("span", { class: "menu-check", "aria-hidden": "true" }, k === current ? "✓" : ""), l)));
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    pop.style.minWidth = `${r.width}px`;
    const left = Math.min(r.left + scrollX, scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12);
    pop.style.left = `${Math.max(12, left)}px`;
    pop.style.top = `${r.bottom + scrollY + 6}px`;
    btn.setAttribute("aria-expanded", "true");
    pop.querySelector(".on")?.focus();
    setTimeout(() => { document.addEventListener("click", outside); document.addEventListener("keydown", keys); window.addEventListener("resize", close); });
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
    setTimeout(() => c.classList.remove("nudge"), 3400);
  };
  const timer = setInterval(pick, 3800);
  setTimeout(pick, 1200);
}

// A tiny, looping demo of the year page. The site's record
// logo plays the cursor: it taps ⓘ, reads, picks Rock, logs an album and
// moves on to the next year. Purely visual, nothing in it is clickable.
const DEMO_ALBUMS = {
  abbey: { id: "9162580e-5df4-32de-80cc-f45a8d8a9b1d", title: "Abbey Road", artist: "The Beatles", score: 94 },
  bleed: { id: "784c0edd-0f37-33a2-9ca5-dff87b4f999c", title: "Let It Bleed", artist: "The Rolling Stones", score: 87 },
  zep2: { id: "33b4653d-006e-3cc1-8afb-386b15a6cd6e", title: "Led Zeppelin II", artist: "Led Zeppelin", score: 83 },
  silent: { id: "7d0a9612-7636-34fe-84d9-445c8df9c0f3", title: "In a Silent Way", artist: "Miles Davis", score: 71 },
  crimson: { id: "a50636b5-5233-3329-a7f3-dba3d0e00ef7", title: "In the Court of the Crimson King", artist: "King Crimson", score: 68 },
  hbs: { id: "e76d4f75-f09b-3f5b-aca9-44ac4489e58d", title: "Hot Buttered Soul", artist: "Isaac Hayes", score: 56 },
  moon: { id: "16506432-d133-3b2f-a504-dc88966dad2a", title: "Moondance", artist: "Van Morrison", score: 83 },
  brew: { id: "a9e30282-5b37-3f92-b897-b9659a1a312b", title: "Bitches Brew", artist: "Miles Davis", score: 80 },
  bridge: { id: "c39f7f80-d42f-3669-9653-230f8e922083", title: "Bridge Over Troubled Water", artist: "Simon and Garfunkel", score: 76 },
  paranoid: { id: "cc053745-c447-3566-8f27-bed5438c9133", title: "Paranoid", artist: "Black Sabbath", score: 73 },
};
const DEMO_LISTS = {
  1969: { All: ["abbey", "bleed", "silent", "hbs"], Rock: ["abbey", "bleed", "zep2", "crimson"] },
  1970: { All: ["moon", "brew", "bridge", "paranoid"] },
};
const DEMO_ABOUT = {
  text: "Recorded over the summer of 1969 at EMI Studios, the last album the four of them made together. " +
    "Side two runs as one long medley, stitched from half-finished songs. " +
    "The cover was shot in ten minutes on the zebra crossing outside the studio.",
  honors: ["Grammy, Best Engineered Recording", "Grammy Hall of Fame", "Rolling Stone's 500 Greatest Albums"],
};

function howToSection() {
  const stage = h("div", { class: "demo", "aria-hidden": "true" });
  const section = h("section", { class: "howto" }, stage);
  const cursor = h("div", { class: "demo-cursor" });
  const page = h("div", { class: "demo-page" });
  stage.append(h("div", { class: "demo-bar" }, h("span", { class: "demo-logo" }), h("span", { class: "demo-search" })), page, cursor);

  const coverFor = key => cover(DEMO_ALBUMS[key].id, DEMO_ALBUMS[key].title, 120, DEMO_ALBUMS[key].artist);
  const row = (key, i) => {
    const a = DEMO_ALBUMS[key];
    return h("div", { class: "demo-row", "data-key": key },
      h("span", { class: "demo-rank" }, i + 1),
      coverFor(key),
      h("div", { class: "demo-info" },
        h("b", null, a.title), h("span", null, a.artist),
        h("div", { class: "demo-foot" }, h("span", { class: "demo-score" }, a.score), h("span", { class: "demo-log" }, "+ Log"))),
      h("span", { class: "demo-i" }, "i"),
      h("div", { class: "demo-about" }, h("div", { class: "demo-about-in" },
        h("p", null, DEMO_ABOUT.text),
        h("small", null, "Honours"),
        DEMO_ABOUT.honors.map(x => h("span", { class: "demo-honor" }, "★ ", x)))));
  };
  const list = h("div", { class: "demo-list" });
  const chips = h("div", { class: "demo-chips" });
  const yearEl = h("b", { class: "demo-year" });
  const next = h("span", { class: "demo-next" });
  page.append(h("div", { class: "demo-head" }, yearEl, next), chips, list);

  function render(year, genre) {
    yearEl.textContent = year;
    next.textContent = `${year + 1} →`;
    chips.replaceChildren(...["All", "Rock", "Jazz", "Soul", "Folk"].map(g => h("span", { class: "demo-chip" + (g === genre ? " on" : "") }, g)));
    list.replaceChildren(...DEMO_LISTS[year][genre].map(row));
  }

  // Timeline plumbing: pauses while off screen, stops for good once the page is gone.
  let visible = false, wake = null, running = false;
  const STOP = Symbol("stop");
  const wait = ms => new Promise(r => setTimeout(r, ms)).then(async () => {
    while (!visible && stage.isConnected) await new Promise(r => (wake = r));
    if (!stage.isConnected) throw STOP;
  });
  const at = el => {
    const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
    return [r.left - s.left + r.width / 2, r.top - s.top + r.height / 2];
  };
  // The record doesn't travel like a mouse pointer: it appears on the control,
  // presses it like a button (squash and a ripple), then fades away.
  async function tap(el, ms) {
    await wait(Math.max(250, ms * 0.6));
    const [x, y] = at(el);
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    cursor.classList.add("show");
    await wait(260);
    cursor.classList.add("press");
    el.classList.add("pressed");
    const ring = h("span", { class: "demo-ripple", style: `left:${x}px;top:${y}px` });
    stage.append(ring);
    setTimeout(() => ring.remove(), 700);
    await wait(160);
    cursor.classList.remove("press");
    el.classList.remove("pressed");
    await wait(200);
    cursor.classList.remove("show");
  }
  const swapList = async (fn) => {
    const rows = [...list.children];
    await Promise.all(rows.map((r, i) => r.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(6px)" }],
      { duration: 220, delay: i * 40, easing: "ease-in", fill: "forwards" }).finished));
    fn();
    [...list.children].forEach((r, i) => r.animate([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }],
      { duration: 360, delay: i * 70, easing: "cubic-bezier(.2,.8,.3,1)", fill: "backwards" }));
  };
  const rowOf = key => list.querySelector(`[data-key="${key}"]`);

  function endState() {
    render(1969, "Rock");
    const log = rowOf("zep2").querySelector(".demo-log");
    log.replaceChildren(...hearts(5)); log.classList.add("done", "hearts");
    rowOf("zep2").classList.add("logged");
    cursor.style.transform = `translate(${stage.clientWidth - 40}px, ${stage.clientHeight - 30}px)`;
  }

  async function loop() {
    for (;;) {
      render(1969, "All");
      page.style.opacity = 1;
      await wait(700);

      // 1. ⓘ opens the story, it gets read a little, ✕ closes it.
      const first = rowOf("abbey"), i = first.querySelector(".demo-i");
      await tap(i, 1000);
      first.classList.add("open"); i.textContent = "✕";
      await wait(900);
      const panel = first.querySelector(".demo-about"), inner = panel.firstChild;
      inner.style.transform = `translateY(${-Math.max(0, inner.offsetHeight - panel.clientHeight)}px)`;
      await wait(2900);
      await tap(i, 400);
      first.classList.remove("open"); i.textContent = "i";
      inner.style.transform = "";
      await wait(700);

      // 2. Rock.
      const rock = chips.children[1];
      await tap(rock, 850);
      chips.children[0].classList.remove("on"); rock.classList.add("on");
      await swapList(() => list.replaceChildren(...DEMO_LISTS[1969].Rock.map(row)));
      await wait(1100);

      // 3. Log Led Zeppelin II with five hearts.
      const zep = rowOf("zep2"), log = zep.querySelector(".demo-log");
      await tap(log, 850);
      const pop = h("div", { class: "demo-rate" }, Array.from({ length: 5 }, () => h("span", null, heart())));
      stage.append(pop);
      const s = stage.getBoundingClientRect(), r = log.getBoundingClientRect();
      pop.style.left = `${Math.max(8, Math.min(r.right - s.left - pop.offsetWidth, stage.clientWidth - pop.offsetWidth - 8))}px`;
      pop.style.top = `${r.top - s.top - pop.offsetHeight - 8}px`;
      pop.animate([{ opacity: 0, transform: "translateY(6px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" });
      await wait(450);
      const five = pop.children[4];
      await tap(five, 550);
      for (const c of pop.children) { c.classList.add("on"); await wait(70); }
      await wait(380);
      pop.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(4px)" }], { duration: 180, fill: "forwards" }).finished.then(() => pop.remove());
      log.replaceChildren(...hearts(5)); log.classList.add("done", "hearts"); zep.classList.add("logged");
      await wait(1300);

      // 4. On to 1970.
      await tap(next, 900);
      await page.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-40px)" }],
        { duration: 280, easing: "ease-in", fill: "forwards" }).finished;
      render(1970, "All");
      await page.animate([{ opacity: 0, transform: "translateX(40px)" }, { opacity: 1, transform: "none" }],
        { duration: 420, easing: "cubic-bezier(.2,.8,.3,1)", fill: "forwards" }).finished;
      await wait(1100);
      await wait(1500);

      // 5. Fade and go again.
      page.style.opacity = 0;
      await wait(700);
    }
  }

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    requestAnimationFrame(endState);
    return section;
  }
  render(1969, "All");
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) { wake?.(); wake = null; }
    if (visible && !running) {
      running = true;
      loop().catch(err => { if (err !== STOP) throw err; });
    }
  }, { threshold: 0.35 });
  io.observe(stage);
  // When the page is left the stage is detached; release any paused step.
  addEventListener("hashchange", () => setTimeout(() => { if (!stage.isConnected) { io.disconnect(); wake?.(); } }), { once: true });
  return section;
}

async function searchPage(type, q, t) {
  searchInput.value = q;
  if (!q) return homePage();

  showLoading(`Searching for “${q}”…`);
  // Our own files first (instant, no MusicBrainz); MusicBrainz only when they
  // find nothing, or when asked for more.
  const local = await API.localSearch(q).catch(() => null);
  if (t !== token) return;
  if (local && (local.artists.length || local.albums.length)) return drawSearch(q, local.artists, local.albums, { canAskMore: true }, t);

  const artistsP = API.searchArtists(q).catch(() => []);
  const albumsP = API.searchAlbums(q).catch(() => []);
  const artists = await artistsP;
  if (t !== token) return;
  drawSearch(q, artists, null, {}, t);
  const albums = await albumsP;
  if (t !== token) return;
  drawSearch(q, artists, albums, {}, t);
}

// albums null = still loading. canAskMore adds "Search all of MusicBrainz".
function drawSearch(q, artists, albums, { canAskMore = false } = {}, t) {
  const logged = Store.all();
  const artistList = artists.slice(0, 6);
  // The top artist is the likeliest tap: start on its discography now.
  if (artistList[0]) API.prefetchArtist(artistList[0].id);
  const artistSection = artistList.length
    ? h("section", { class: "search-section" },
        h("h2", null, "Artists"),
        h("ul", { class: "artist-list" }, artistList.map(ar => {
          const count = logged.filter(e => e.artistId === ar.id).length;
          const details = ar.local
            ? (ar.albumCount ? `${ar.albumCount} ${ar.albumCount === 1 ? "album" : "albums"}` : "")
            : [ar.type, ar.country, ar.disambiguation].filter(Boolean).join(" · ");
          const warm = () => API.prefetchArtist(ar.id);
          return h("li", null,
            h("a", { href: `#/artist/${ar.id}`, class: "artist-row", onpointerdown: warm, onmouseenter: warm, onfocus: warm },
              h("span", { class: "artist-avatar", "aria-hidden": "true" }, initials(ar.name)),
              h("span", { class: "artist-text" },
                h("strong", null, ar.name),
                details ? h("span", { class: "muted" }, details) : null),
              count ? h("span", { class: "badge" }, `${count} logged`) : null));
        })))
    : null;
  let albumSection;
  if (albums == null) albumSection = h("section", { class: "search-section" }, h("h2", null, "Albums"), h("p", { class: "muted loading-line" }, "Finding albums…"));
  else if (albums.length) albumSection = h("section", { class: "search-section" }, h("h2", null, "Albums"), h("div", { class: "album-grid" }, albums.map(rg => albumCard(toAlbum(rg)))));
  else if (!artistList.length) albumSection = h("p", { class: "empty" }, "Nothing found. Check the spelling, or try just the artist or album name.");

  let more = null;
  if (canAskMore) {
    const btn = h("button", { type: "button", class: "btn secondary" }, "Search all of MusicBrainz");
    const note = h("span", { class: "muted" });
    btn.addEventListener("click", async () => {
      btn.disabled = true; btn.textContent = "Searching MusicBrainz…"; note.textContent = "";
      const [mbArtists, mbAlbums] = await Promise.all([API.searchArtists(q).catch(() => null), API.searchAlbums(q).catch(() => null)]);
      if (t !== token) return;
      if (!mbArtists && !mbAlbums) {
        btn.disabled = false; btn.textContent = "Search all of MusicBrainz";
        note.textContent = " MusicBrainz is busy right now. Try again in a minute.";
        return;
      }
      const ids = new Set(artists.map(a => a.id)), albumIds = new Set(albums.map(a => a.id));
      drawSearch(q, [...artists, ...(mbArtists || []).filter(a => !ids.has(a.id))], [...albums, ...(mbAlbums || []).filter(a => !albumIds.has(a.id))], {}, t);
    });
    more = h("p", { class: "search-more" }, btn, note);
  }
  app.replaceChildren(...[h("h1", null, `Results for “${q}”`), artistSection, albumSection, more].filter(Boolean));
}

async function artistPage(id, t) {
  showLoading("Loading discography…");
  // Our own file first: the page draws straight away, with no MusicBrainz
  // request. MusicBrainz then fills in the rest (EPs, other releases, details)
  // in the background; if it's busy, the page simply stays as it is.
  const local = await API.localArtist(id).catch(() => null);
  if (t !== token) return;
  if (local) {
    drawArtist(id, local.artist, local.groups, true);
    try {
      const [artist, groups] = await Promise.all([API.getArtist(id, { background: true }), API.getDiscography(id, null, { background: true })]);
      if (t !== token || !groups.length) return;
      const y = window.scrollY;
      drawArtist(id, artist, groups, true);
      if (y) window.scrollTo(0, y);
    } catch { /* MusicBrainz busy: keep our own list */ }
    return;
  }

  // Draw as soon as the first page of the discography is in; a big one fills
  // in as the rest arrives.
  const artistP = API.getArtist(id);
  let drawnWith = 0;
  const firstPage = new Promise(resolve => {
    API.getDiscography(id, async (groups, done) => {
      resolve();
      if (t !== token || groups.length === drawnWith) return;
      const artist = await artistP.catch(() => null);
      if (!artist || t !== token) return;
      const y = window.scrollY;
      drawnWith = groups.length;
      drawArtist(id, artist, groups, done);
      if (y) window.scrollTo(0, y);
    }).then(resolve, resolve);
  });
  const [artist, groups] = await Promise.all([artistP, API.getDiscography(id)]);
  await firstPage;
  if (t !== token || groups.length === drawnWith) return;
  drawnWith = groups.length;
  drawArtist(id, artist, groups, true);
}

function drawArtist(id, artist, groups, done) {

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
          avg != null ? h("span", { class: "muted" }, ` · `, h("span", { class: "heart-ink" }, heart()), ` ${avg.toFixed(1)} on average`) : null),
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
      ? timeline(groupBy(shown, a => a.year || "Year unknown"), as => h("div", { class: "album-grid" }, as.map(a => albumCard(a, { showArtist: false }))))
      : h("p", { class: "empty" }, "MusicBrainz doesn't list any albums for this artist."),
    done ? "" : h("p", { class: "muted loading-line" }, "Loading more…"),
  );
}

async function albumPage(id, t, yearParam) {
  showLoading("Loading album…");
  // Albums opened from the charts carry their year, so the page can show
  // straight away from our own chart data; only the tracklist comes from
  // MusicBrainz, which can be slow (about one request a second).
  const year = /^\d{4}$/.test(yearParam || "") ? Number(yearParam) : null;
  let chart = null, rank = null, topN = null, lists = null, chartYear = year;
  // Find the album in a year's chart (its own year, or the one either side,
  // as release dates sometimes disagree).
  const findInCharts = async years => {
    for (const y of years) {
      const data = await Charts.getYear(y).catch(() => null);
      const hit = data?.albums?.[id];
      if (hit) return { chart: hit, rank: data.lists.all.indexOf(id) + 1 || null, topN: data.topN, lists: data.lists, year: y };
    }
    return null;
  };
  if (year) {
    // Ask MusicBrainz at the same time, so an album that isn't in our charts
    // doesn't wait for the chart file first (shared with the tracklist request).
    API.getAlbumWithTracks(id, { tries: 1 }).catch(() => {});
    const found = await findInCharts([year]);
    if (t !== token) return;
    if (found) ({ chart, rank, topN, lists } = found);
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
  const chartSlot = chart ? albumChartSection(chart, chartYear, rank, topN, lists) : h("div");
  const rankSlot = h("span", { class: "eyebrow-rank" }, chart ? [" · ", albumRankLink(chartYear, rank, topN, chart.allTime)] : null);

  app.replaceChildren(
    h("section", { class: "album-header" },
      cover(id, album.title, 500, album.artist),
      h("div", { class: "album-header-info" },
        h("p", { class: "muted eyebrow" }, album.type || "Album", rankSlot),
        h("h1", { class: "album-title-row" }, album.title, starButton(album, () => render({ keepScroll: true }))),
        album.artistId ? h("a", { href: `#/artist/${album.artistId}`, class: "album-header-artist" }, album.artist) : h("p", null, album.artist),
        h("p", { class: "muted" }, album.date ? formatDate(album.date.length === 10 ? album.date : null) || album.year : "Release date unknown"),
        h("div", { class: "album-header-actions" },
          Preview.button(album),
          spotifyButton(album),
          entry ? null : h("button", { class: "btn small", onclick: () => openLog(album) }, "+ Log this album")),
        entry
          ? h("div", { class: "my-log" },
              h("div", { class: "my-log-top" },
                entry.rating != null ? h("span", { class: "big-hearts", title: heartText(entry.rating) }, hearts(entry.rating)) : h("span", { class: "badge listened" }, h("span", { class: "mini-record", "aria-hidden": "true" }), "Listened"),
                h("span", { class: "muted" }, `Logged ${formatDate(entry.listenedOn)}`)),
              entry.review ? h("p", { class: "my-review" }, entry.review) : null,
              h("button", { class: "btn secondary", onclick: () => openLog(album) }, "Edit log"))
          : null,
      ),
    ),
    tracks,
    chartSlot,
    notesSection(album, entry),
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
          multi ? h("h3", null, `${m.format || "Disc"} ${i + 1}`) : "",
          h("ol", null, (m.tracks || []).map((tr, j) =>
            h("li", null, h("span", { class: "track-title" }, tr.title), h("span", { class: "track-end" }, trackStar(album, tr.title), h("span", { class: "muted" }, fmt(tr.length)), Preview.trackButton(album, tr.title, i + 1, j + 1))))),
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

  // Opened from search or an artist page: look it up in the charts by its year.
  if (!chart && /^\d{4}$/.test(album.year || "")) {
    const y = Number(album.year);
    const found = await findInCharts([y, y + 1, y - 1]);
    if (t !== token || !found) return;
    chartSlot.replaceWith(albumChartSection(found.chart, found.year, found.rank, found.topN, found.lists));
    rankSlot.replaceChildren(" · ", albumRankLink(found.year, found.rank, found.topN, found.chart.allTime));
  }
}

function trackStar(album, title) {
  const on = !!Store.get(album.id)?.favTracks?.includes(title);
  return h("button", { type: "button", class: "track-star" + (on ? " on" : ""), "aria-pressed": String(on), title: "Favourite track",
    onclick: e => { const now = Store.toggleTrack(album, title); const b = e.currentTarget; b.classList.toggle("on", now); b.setAttribute("aria-pressed", String(now)); } },
    starIcon());
}

// Items in order, grouped by a label: [[label, [items]], …], keeping first-seen order.
function groupBy(items, labelOf) {
  const groups = new Map();
  for (const x of items) { const k = labelOf(x); groups.set(k, [...(groups.get(k) || []), x]); }
  return [...groups];
}
// Release order as a timeline: a line down the side, a dot and heading per
// group (a year or a month), and the group's albums beside it.
function timeline(groups, body) {
  return h("div", { class: "vtimeline" }, groups.map(([label, items]) =>
    h("section", { class: "vt-group" },
      h("div", { class: "vt-mark" }, h("span", { class: "vt-dot", "aria-hidden": "true" }), h("h3", null, label)),
      body(items))));
}

// Prompts for the Thoughts box, one picked at random each time it shows, to
// give people an idea of what to write.
const THOUGHT_PROMPTS = [
  t => `What does ${t} mean to you?`,
  t => `Where were you when you first heard ${t}?`,
  () => "Which track got you, and why?",
  () => "Who would you play this to first?",
  () => "What does it sound like to you? A place, a season, a time of day?",
  () => "Did it grow on you, or hit you straight away?",
  () => "What would you tell someone who's never heard it?",
  () => "Is there a lyric that stuck with you?",
  () => "What does it remind you of?",
  () => "Front to back, or a few favourites?",
  () => "How did you find it?",
  () => "Has it changed for you over the years?",
];
const thoughtPrompt = title => THOUGHT_PROMPTS[Math.floor(Math.random() * THOUGHT_PROMPTS.length)](title || "this album");

let meFilter = "";
let meSort = "high";

function mePage() {
  const entries = Store.all();
  const favCount = entries.filter(e => e.starred).length;
  const artistCount = new Set(entries.map(e => e.artistId || e.artist)).size;

  const grid = h("div", { class: "album-grid" });
  const empty = h("p", { class: "empty" });

  function fill() {
    const q = meFilter.toLowerCase();
    const sorters = {
      recent: (x, y) => (y.listenedOn + y.updatedAt).localeCompare(x.listenedOn + x.updatedAt),
      high: (x, y) => ((y.rating ?? -1) - (x.rating ?? -1)) || (y.listenedOn + y.updatedAt).localeCompare(x.listenedOn + x.updatedAt),
      fav: (x, y) => (y.starred - x.starred) || (y.rating ?? -1) - (x.rating ?? -1),
      artist: (x, y) => x.artist.localeCompare(y.artist) || (x.year || "").localeCompare(y.year || ""),
      year: (x, y) => (x.year || "9999").localeCompare(y.year || "9999") || x.title.localeCompare(y.title), // oldest first
    };
    const list = entries
      .filter(e => !q || e.title.toLowerCase().includes(q) || e.artist.toLowerCase().includes(q))
      .sort(sorters[meSort]);
    if (meSort === "year") {
      // Release order as a timeline: a line down the side with a dot per year,
      // that year's albums beside it, oldest first.
      grid.className = "log-timeline";
      grid.replaceChildren(timeline(groupBy(list, e => e.year || "Year unknown"), es => h("div", { class: "album-grid" }, es.map(e => albumCard(e, { showReview: true })))));
    } else {
      grid.className = "album-grid";
      grid.replaceChildren(...list.map(e => albumCard(e, { showReview: true })));
    }
    empty.textContent = entries.length ? "Nothing matches that filter." : "Your listenography is empty. Search for an artist to start logging.";
    empty.hidden = list.length > 0;
  }

  app.replaceChildren(
    h("div", { class: "section-head" },
      h("div", null,
        h("h1", null, "My listenography"),
        h("p", { class: "muted" },
          `${entries.length} album${entries.length === 1 ? "" : "s"} · ${artistCount} artist${artistCount === 1 ? "" : "s"}`,
          favCount ? ` · ${favCount} favourite${favCount === 1 ? "" : "s"}` : "")),
      ),
    entries.length
      ? h("div", { class: "controls" },
          h("input", { type: "search", placeholder: "Filter by album or artist…", value: meFilter, "aria-label": "Filter", oninput: e => { meFilter = e.target.value; fill(); } }),
          menuPicker("Sort", [["high", "Most loved"], ["recent", "Recently logged"], ["fav", "Favourites first"], ["artist", "Artist A–Z"], ["year", "Release year"]],
            meSort, v => { meSort = v; fill(); }),
          entries.some(e => e.rating != null) ? copyHeartsButton(entries) : null)
      : "",
    grid,
    empty,
  );
  fill();
}

// Your hearts as plain text to paste into the chart data (until accounts exist):
// one album a line, "id | hearts | ★ | Title — Artist", most loved first.
function heartsText(entries) {
  const rated = entries.filter(e => e.rating != null).sort((x, y) => y.rating - x.rating || x.artist.localeCompare(y.artist));
  return ["I ♥ Music hearts", ...rated.map(e => `${e.id} | ${e.rating} | ${e.starred ? "★" : "-"} | ${e.title} — ${e.artist}`)].join("\n");
}

function copyHeartsButton(entries) {
  const label = "Copy my hearts";
  const btn = h("button", { type: "button", class: "btn small secondary copy-hearts" }, label);
  let box = null;
  btn.addEventListener("click", async () => {
    const text = heartsText(entries);
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Copied";
      setTimeout(() => { btn.textContent = label; }, 2000);
    } catch {
      // No clipboard (blocked or older browser): the text, selected, to copy by hand.
      if (!box) {
        box = h("textarea", { class: "copy-hearts-box", readonly: true, rows: 6, "aria-label": "Your hearts" });
        btn.closest(".controls").after(box);
      }
      box.value = text;
      box.focus(); box.select();
    }
  });
  return btn;
}

// ---------- Notes (shared reviews): the look is here, posting opens later ----------

// What an album means to people. For now only your own logged note shows;
// the rest are empty sleeves waiting to be filled.
function notesSection(album, entry) {
  const sort = h("div", { class: "notes-sort", role: "group", "aria-label": "Order" },
    h("button", { type: "button", class: "on", "aria-pressed": "true" }, "Most loved"),
    h("button", { type: "button", "aria-pressed": "false" }, "Shuffle"));
  sort.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    sort.querySelectorAll("button").forEach(x => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-pressed", String(on)); });
  });
  const mine = entry?.review
    ? h("article", { class: "note-card mine" },
        h("div", { class: "note-head" },
          h("span", { class: "note-who" }, "You"),
          entry.rating ? h("span", { class: "note-hearts" }, hearts(entry.rating)) : ""),
        h("p", null, entry.review),
        h("div", { class: "note-foot" }, h("span", { class: "note-love", "aria-label": "Loves" }, heart(false), "0")))
    : "";
  return h("section", { class: "notes" },
    h("div", { class: "notes-head" },
      h("h2", null, "Thoughts"),
      sort,
      h("a", { href: "#/people", class: "notes-board" }, "Top contributors →")),
    h("form", { class: "note-compose", onsubmit: e => e.preventDefault() },
      h("textarea", { rows: 3, placeholder: thoughtPrompt(album.title), "aria-label": "Your thoughts", disabled: true }),
      h("div", { class: "note-compose-foot" },
        h("span", { class: "soon-stamp" }, "Opening soon"),
        h("button", { type: "submit", class: "btn small", disabled: true }, "Post"))),
    h("div", { class: "notes-list" }, mine,
      Array.from({ length: mine ? 2 : 3 }, () => h("div", { class: "note-card empty", "aria-hidden": "true" },
        h("span", { class: "ghost-line w40" }), h("span", { class: "ghost-line" }), h("span", { class: "ghost-line w70" })))));
}

// The people whose notes others love most.
function peoplePage() {
  app.replaceChildren(
    h("div", { class: "section-head" },
      h("div", null,
        h("h1", null, "Top contributors"),
        h("p", { class: "muted" }, "The people whose thoughts are loved most."))),
    h("ol", { class: "board" },
      Array.from({ length: 8 }, (_, i) => h("li", { class: "board-row empty" },
        h("span", { class: "board-rank" }, String(i + 1)),
        h("span", { class: "board-avatar", "aria-hidden": "true" }),
        h("span", { class: "ghost-line" }),
        h("span", { class: "board-loves" }, heart(false), "–")))),
    h("p", { class: "soon-stamp board-soon" }, "Opening soon"));
}

// ---------- About ----------
function aboutPage() {
  const sec = (title, ...body) => h("section", { class: "about-sec" }, h("h2", null, title), ...body);
  const p = text => h("p", null, text);
  app.replaceChildren(h("article", { class: "about-page" },
    h("h1", null, "About I \u2665 Music"),
    h("p", { class: "lede" }, "A home for the albums that stay with you."),
    sec("Our message",
      p("Everyone has an album that changed something for them. The one from a long drive, a hard year, a first gig, or a bedroom with the door shut. I \u2665 Music is a place to celebrate those albums, and to find the next one."),
      p("Wander through the years and genres, learn the stories behind the records you love, and keep a record of everything you\u2019ve listened to. Give hearts, share what an album means to you, and see what it meant to others. Every taste is welcome here.")),
    sec("How the charts are made",
      p("Every album\u2019s score is a mix of sales, chart success, critic reviews and the great best-of lists. Your hearts count too, and they\u2019ll play a bigger part as the site grows.")),
    sec("Where we\u2019re going",
      p("We want every album page to tell its story. Experts will write about each album\u2019s influence and impact: what it changed, who it inspired, and how it fits its time."),
      p("We also want the charts to belong more and more to music lovers. As people share their hearts and thoughts, your love for an album will shape where it ranks.")),
    sec("Where the data comes from",
      h("p", { class: "muted" }, "Album details from MusicBrainz and covers from the Cover Art Archive. Reviews, chart peaks, sales and best-of lists from Wikipedia and published best-of lists."))));
}

// ---------- Activity ----------
// What you (and, once accounts open, your friends) have been listening to.

const ACT_VERB = { logged: "listened to", rated: "updated hearts for", favourited: "favourited", thoughts: "wrote about" };

function timeAgo(iso) {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60e3);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h`;
  const days = Math.round(mins / 1440);
  return days < 7 ? `${days}d` : formatDate(iso.slice(0, 10));
}
function dayLabel(iso) {
  const d = new Date(iso), now = new Date();
  const key = x => x.toLocaleDateString("en-CA");
  if (key(d) === key(now)) return "Today";
  if (key(d) === key(new Date(now - 864e5))) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

function initials(name) { return (name || "?").trim().split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase(); }
// A plain head-and-shoulders outline for anyone without a name or picture yet.
const PERSON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="4"/><path d="M4.5 21c.8-4 3.8-6.3 7.5-6.3s6.7 2.3 7.5 6.3"/></svg>';
const personIcon = () => Object.assign(h("span", { class: "avatar-person" }), { innerHTML: PERSON_SVG });
const avatar = person => h("span", { class: "avatar", "aria-hidden": "true" }, person ? initials(person.name) : personIcon());

function activityItem(a, person) {
  const al = a.album;
  const title = al.id ? h("a", { href: `#/album/${al.id}${al.year ? "/" + al.year : ""}`, class: "act-title" }, al.title) : h("span", { class: "act-title" }, al.title);
  return h("li", { class: "act-item" },
    avatar(person),
    h("div", { class: "act-body" },
      h("p", { class: "act-line" },
        h("strong", null, person ? person.name : (Social.profile().name || "You")), " ", ACT_VERB[a.type] || "listened to", " ", title,
        h("span", { class: "muted" }, ` · ${al.artist}`)),
      a.rating != null || a.starred
        ? h("div", { class: "act-meta" },
            a.starred ? h("span", { class: "fav-chip", title: "Favourite album" }, starIcon()) : null,
            a.rating != null ? h("span", { class: "heart-row act-hearts", title: heartText(a.rating) }, hearts(a.rating)) : null)
        : null,
      a.text && a.type === "thoughts" ? h("blockquote", { class: "act-quote" }, a.text) : null),
    al.id ? h("a", { href: `#/album/${al.id}${al.year ? "/" + al.year : ""}`, class: "act-cover", tabindex: "-1", "aria-hidden": "true" }, cover(al.id, al.title, 250, al.artist)) : h("span"),
    h("time", { class: "act-time", datetime: a.at }, timeAgo(a.at)));
}

async function activityPage(tab, t) {
  tab = tab === "friends" ? "friends" : "you";
  const tabs = h("div", { class: "toggle" },
    h("button", { class: tab === "friends" ? "active" : "", onclick: () => { location.hash = "#/activity/friends"; } }, "Friends"),
    h("button", { class: tab === "you" ? "active" : "", onclick: () => { location.hash = "#/activity/you"; } }, "You"));
  const head = h("div", { class: "section-head" }, h("h1", null, "Activity"), tabs);

  if (tab === "you") {
    const items = Store.activity();
    if (!items.length) {
      app.replaceChildren(head, h("div", { class: "shelf-empty" }, Array.from({ length: 6 }, () =>
        h("button", { type: "button", class: "shelf-slot", "aria-label": "Log an album", onclick: focusSearchToLog }, h("span", { "aria-hidden": "true" }, "+")))));
      return;
    }
    app.replaceChildren(head, h("div", { class: "act-feed" },
      groupBy(items, a => dayLabel(a.at)).map(([day, list]) =>
        h("section", { class: "act-day" }, h("h3", null, day), h("ol", { class: "act-list" }, list.map(a => activityItem(a)))))));
    return;
  }

  const feed = await Social.friendsActivity();
  if (t !== token) return;
  app.replaceChildren(head,
    feed.length
      ? h("div", { class: "act-feed" }, groupBy(feed, a => dayLabel(a.at)).map(([day, list]) =>
          h("section", { class: "act-day" }, h("h3", null, day), h("ol", { class: "act-list" }, list.map(a => activityItem(a, a.person))))))
      : h("div", { class: "act-ghosts" },
          h("ol", { class: "act-list ghost" }, Array.from({ length: 5 }, () => h("li", { class: "act-item empty", "aria-hidden": "true" },
            h("span", { class: "avatar" }), h("div", { class: "act-body" }, h("span", { class: "ghost-line w70" }), h("span", { class: "ghost-line w40" })),
            h("span", { class: "act-cover ghost-cover" }), h("span")))),
          h("div", { class: "act-ghost-foot" },
            Social.live ? null : h("p", { class: "soon-stamp" }, "Opening soon"),
            h("a", { href: "#/friends", class: "btn secondary" }, "Find friends"))));
}

// ---------- Friends ----------

async function friendsPage(t) {
  const me = Social.profile();
  const nameInput = h("input", { type: "text", value: me.name, placeholder: "Your name", maxlength: "40", "aria-label": "Your name",
    onchange: e => Social.setName(e.target.value) });
  const results = h("ol", { class: "people-list" });
  const search = h("input", { type: "search", placeholder: "Find people", "aria-label": "Find people", autocomplete: "off" });
  let q = 0;
  search.addEventListener("input", async () => {
    const mine = ++q, term = search.value.trim();
    const found = term ? await Social.searchUsers(term) : [];
    if (mine !== q) return;
    results.replaceChildren(...found.map(personRow));
    results.hidden = !found.length;
    searchSoon.hidden = !(term && !found.length && !Social.live);
  });
  results.hidden = true;
  const searchSoon = h("p", { class: "soon-stamp" }, "Opening soon");
  searchSoon.hidden = true;

  const friends = await Social.friends();
  if (t !== token) return;
  app.replaceChildren(
    h("div", { class: "section-head" }, h("h1", null, "Friends")),
    h("div", { class: "me-card" },
      h("span", { class: "avatar big" }, me.name ? initials(me.name) : personIcon()),
      h("div", { class: "me-card-body" },
        nameInput,
        h("p", { class: "muted" }, `${Store.all().length} albums in your listenography`))),
    h("div", { class: "people-search" }, search, results, searchSoon),
    h("section", { class: "people-section" },
      h("h2", null, "Your friends"),
      friends.length
        ? h("ol", { class: "people-list" }, friends.map(personRow))
        : h("div", null,
            h("ol", { class: "board" }, Array.from({ length: 4 }, () => h("li", { class: "board-row empty friend-ghost", "aria-hidden": "true" },
              h("span", { class: "avatar" }, personIcon()), h("span", { class: "ghost-line" }), h("span", { class: "ghost-line w40" })))),
            Social.live ? null : h("p", { class: "soon-stamp board-soon" }, "Opening soon"))));
}

function personRow(p) {
  const btn = h("button", { type: "button", class: "btn small" + (Social.isFriend(p.id) ? " secondary" : ""),
    onclick: async () => {
      const now = !Social.isFriend(p.id);
      await (now ? Social.addFriend(p.id) : Social.removeFriend(p.id));
      btn.textContent = now ? "Friends" : "Add friend";
      btn.classList.toggle("secondary", now);
    } }, Social.isFriend(p.id) ? "Friends" : "Add friend");
  return h("li", { class: "person-row" }, h("span", { class: "avatar" }, initials(p.name)),
    h("div", null, h("strong", null, p.name), h("span", { class: "muted" }, ` @${p.handle}`)), btn);
}

// ---------- Waffle: every section, one tap away ----------
const WAFFLE_ITEMS = [
  ["#/", "Home"],
  ["#/charts/all/all", "Discover"],
  ["#/alltime", "All time"],
  ["#/me", "My listenography"],
  ["#/activity/you", "Activity"],
  ["#/friends", "Friends"],
  ["#/people", "Top contributors"],
  ["#/about", "About"],
];
(function waffle() {
  const nav = document.querySelector(".site-nav");
  const btn = h("button", { type: "button", class: "waffle-btn", "aria-label": "All sections", "aria-haspopup": "menu", "aria-expanded": "false" });
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
    [5, 12, 19].flatMap(y => [5, 12, 19].map(x => `<circle cx="${x}" cy="${y}" r="2" fill="currentColor"/>`)).join("") + "</svg>";
  nav.append(btn);
  let pop = null;
  const close = () => {
    pop?.remove(); pop = null; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", outside); document.removeEventListener("keydown", esc); window.removeEventListener("resize", close);
  };
  const outside = e => { if (pop && !pop.contains(e.target)) close(); };
  const esc = e => { if (e.key === "Escape") { close(); btn.focus(); } };
  btn.addEventListener("click", e => {
    e.stopPropagation();
    if (pop) return close();
    const here = location.hash || "#/";
    pop = h("nav", { class: "waffle-pop", "aria-label": "All sections" },
      WAFFLE_ITEMS.map(([href, label]) => {
        const page = href.split("/")[1] || "";
        const on = (here.replace(/^#\/?/, "").split("/")[0] || "") === page;
        return h("a", { href, class: "waffle-item" + (on ? " on" : ""), "aria-current": on ? "page" : null, onclick: close }, label);
      }));
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    pop.style.top = `${r.bottom + scrollY + 8}px`;
    pop.style.left = `${Math.max(12, Math.min(r.right + scrollX - pop.offsetWidth, scrollX + document.documentElement.clientWidth - pop.offsetWidth - 12))}px`;
    btn.setAttribute("aria-expanded", "true");
    setTimeout(() => { document.addEventListener("click", outside); document.addEventListener("keydown", esc); window.addEventListener("resize", close); });
    addEventListener("hashchange", close, { once: true });
  });
})();

// ---------- Log dialog ----------

const dialog = document.getElementById("log-dialog");
const logForm = document.getElementById("log-form");
const ratingOptions = document.getElementById("rating-options");
let logTarget = null;

// Five hearts, each in two halves: the left half of a heart gives half a heart.
// Tapping the amount that's already chosen clears it.
ratingOptions.append(
  h("input", { type: "radio", name: "rating", value: "", hidden: true }),
  ...[1, 2, 3, 4, 5].map(n =>
    h("span", { class: "rating-option" },
      Object.assign(h("span", { class: "rating-heart", "aria-hidden": "true" }), { innerHTML: ROUND_HEART + `<span class="rating-fill">${ROUND_HEART}</span>` }),
      ...[n - 0.5, n].map((v, i) =>
        h("label", { class: "rating-half " + (i ? "right" : "left"), title: heartText(v) },
          h("input", { type: "radio", name: "rating", value: String(v), tabindex: "-1", "aria-hidden": "true" }))))),
);
const ratingValue = h("span", { class: "rating-value", "aria-live": "polite" });
document.querySelector(".rating-picker legend").append(ratingValue);
const heartWords = v => v ? `${Math.floor(v) || ""}${v % 1 ? "½" : ""} ${v > 1 ? "hearts" : "heart"}` : "";
const paintHearts = upTo => {
  ratingOptions.querySelectorAll(".rating-option").forEach((o, i) => {
    o.classList.toggle("on", upTo >= i + 1);
    o.classList.toggle("half", upTo === i + 0.5);
  });
  ratingValue.textContent = upTo ? ` · ${heartWords(upTo)}` : "";
};
const chosenHearts = () => Number(logForm.querySelector("input[name=rating]:checked")?.value || 0);
const setHearts = v => { logForm.querySelector(`input[name=rating][value="${v || ""}"]`).checked = true; paintHearts(v); };

// Tap or slide a finger (or mouse) along the hearts: the left half of a heart
// gives half, the right half a whole one. Tapping your current rating clears it.
// Works on the whole row, so you don't have to hit an exact spot.
const heartAt = x => {
  const opts = [...ratingOptions.querySelectorAll(".rating-option")];
  const first = opts[0].getBoundingClientRect(), last = opts[opts.length - 1].getBoundingClientRect();
  if (x <= first.left) return 0.5;
  if (x >= last.right) return 5;
  for (const [i, o] of opts.entries()) {
    const r = o.getBoundingClientRect();
    if (x < r.right + 1) return i + (x < r.left + r.width / 2 ? 0.5 : 1);
  }
  return 5;
};
let drag = null;
ratingOptions.addEventListener("pointerdown", e => {
  ratingOptions.classList.remove("kb");
  if (e.button > 0) return;
  e.preventDefault();
  ratingOptions.setPointerCapture(e.pointerId);
  drag = { start: chosenHearts(), x: e.clientX, moved: false, v: heartAt(e.clientX) };
  paintHearts(drag.v);
  ratingOptions.classList.add("dragging");
});
ratingOptions.addEventListener("pointermove", e => {
  const v = heartAt(e.clientX);
  if (!drag) { if (e.pointerType === "mouse") paintHearts(v); return; }
  if (Math.abs(e.clientX - drag.x) > 6) drag.moved = true;
  if (v !== drag.v) { drag.v = v; paintHearts(v); navigator.vibrate?.(5); }
});
const endDrag = cancel => {
  if (!drag) return;
  const { start, moved, v } = drag;
  drag = null;
  ratingOptions.classList.remove("dragging");
  if (cancel) return paintHearts(chosenHearts());
  setHearts(!moved && v === start ? 0 : v);
};
ratingOptions.addEventListener("pointerup", () => endDrag(false));
ratingOptions.addEventListener("pointercancel", () => endDrag(true));
ratingOptions.addEventListener("pointerleave", e => { if (!drag && e.pointerType === "mouse") paintHearts(chosenHearts()); });
ratingOptions.addEventListener("click", e => e.preventDefault()); // the pointer handlers do the work
// Keyboard: arrows move half a heart at a time.
ratingOptions.tabIndex = 0;
ratingOptions.setAttribute("role", "slider");
ratingOptions.setAttribute("aria-label", "Hearts");
ratingOptions.setAttribute("aria-valuemin", "0");
ratingOptions.setAttribute("aria-valuemax", "5");
ratingOptions.addEventListener("keydown", e => {
  const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
  if (step == null) return;
  e.preventDefault();
  ratingOptions.classList.add("kb"); // show the focus ring only for keyboard use
  setHearts(Math.min(5, Math.max(0, chosenHearts() + step)));
});
new MutationObserver(() => ratingOptions.setAttribute("aria-valuenow", String(chosenHearts()))).observe(ratingValue, { childList: true, characterData: true, subtree: true });

function openLog(album) {
  logTarget = album;
  const entry = Store.get(album.id);
  document.getElementById("log-title").textContent = album.title;
  document.getElementById("log-artist").textContent = [album.artist, album.year].filter(Boolean).join(" · ");
  document.getElementById("log-cover").replaceChildren(cover(album.id, album.title, 250, album.artist));
  const rating = entry?.rating != null ? String(entry.rating) : "";
  logForm.querySelector(`input[name=rating][value="${rating}"]`).checked = true;
  paintHearts(chosenHearts());
  ratingOptions.classList.remove("kb");
  logForm.starred.checked = !!entry?.starred;
  logForm.review.value = entry?.review || "";
  logForm.review.placeholder = thoughtPrompt(album.title);
  document.getElementById("log-remove").hidden = !entry;
  dialog.showModal();
}

logForm.addEventListener("submit", () => {
  const fd = new FormData(logForm);
  const { id, title, artist, artistId, year } = logTarget;
  Store.save({ id, title, artist, artistId, year, rating: fd.get("rating"), starred: fd.get("starred") === "on", listenedOn: Store.get(id)?.listenedOn || today(), review: fd.get("review").trim() });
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
