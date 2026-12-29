// MusicBrainz + Cover Art Archive client.
// MusicBrainz asks for at most ~1 request per second, so requests are queued.
const API = (() => {
  const MB = "https://musicbrainz.org/ws/2";
  const CAA = "https://coverartarchive.org";
  // MusicBrainz allows ~1 request/second per IP on average and answers 503 to
  // everything once you go over, so stay well under it.
  const GAP_MS = 1000; // their stated limit; 503s still back everything off
  const CACHE_PREFIX = "mb2:";
  const CACHE_DAYS = 7;
  const LAST_KEY = "mb:lastRequest";

  const memCache = new Map();
  // Requests wait here for their turn. What you opened goes before anything
  // fetched in advance (background), but never faster than GAP_MS apart.
  const waiters = [];
  let pumping = false;
  // Remembered across page refreshes, so reloading doesn't cause a burst.
  let lastRequest = Number(localStorage.getItem(LAST_KEY)) || 0;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function waitTurn(background = false) {
    return new Promise(resolve => {
      waiters.push({ resolve, background });
      pump();
    });
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (waiters.length) {
        // Re-checked after every sleep: a 503 can push lastRequest later meanwhile.
        const wait = lastRequest + GAP_MS - Date.now();
        if (wait > 0) { await sleep(Math.min(wait, 60000)); continue; }
        const i = waiters.findIndex(w => !w.background);
        const [next] = waiters.splice(i < 0 ? 0 : i, 1);
        lastRequest = Date.now();
        try { localStorage.setItem(LAST_KEY, String(lastRequest)); } catch { /* ignore */ }
        next.resolve();
      }
    } finally {
      pumping = false;
    }
  }

  // After a 503, hold back every queued request, not just the one that failed.
  function coolDown(ms) {
    lastRequest = Math.max(lastRequest, Date.now() + ms - GAP_MS);
  }

  // Results are kept in localStorage for a week, so pages you've seen before
  // load instantly and don't use up the rate limit.
  function readCache(key) {
    try {
      const item = JSON.parse(localStorage.getItem(CACHE_PREFIX + key));
      if (item && Date.now() - item.t < CACHE_DAYS * 864e5) return item.d;
    } catch { /* ignore bad entries */ }
    return null;
  }

  function writeCache(key, data) {
    const value = JSON.stringify({ t: Date.now(), d: data });
    try {
      localStorage.setItem(CACHE_PREFIX + key, value);
    } catch {
      // Storage full: drop cached MusicBrainz data (never your log) and try once more.
      for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
      try { localStorage.setItem(CACHE_PREFIX + key, value); } catch { /* give up */ }
    }
  }

  async function get(path, params = {}, { tries = 3, background = false } = {}) {
    const url = new URL(MB + path);
    for (const [k, v] of Object.entries({ ...params, fmt: "json" })) url.searchParams.set(k, v);
    const key = url.toString();

    if (memCache.has(key)) return memCache.get(key);
    const cached = readCache(key);
    if (cached) {
      memCache.set(key, Promise.resolve(cached));
      return cached;
    }

    // Share one in-flight request between callers asking for the same URL.
    const promise = fetchWithRetry(key, tries, background).then(data => {
      writeCache(key, data);
      return data;
    });
    memCache.set(key, promise);
    promise.catch(() => memCache.delete(key));
    return promise;
  }

  // 503 means "slow down" (or MusicBrainz is overloaded). It sometimes arrives
  // without CORS headers, which the browser reports as a network error.
  async function fetchWithRetry(url, tries = 3, background = false) {
    let lastError;
    for (let attempt = 0; attempt < tries; attempt++) {
      await waitTurn(background);
      try {
        const res = await fetch(url, { headers: { Accept: "application/json" } });
        if (res.ok) return await res.json();
        lastError = new Error(`MusicBrainz returned ${res.status}`);
        if (res.status !== 429 && res.status < 500) break; // e.g. 404: retrying won't help
        const retryAfter = Number(res.headers.get("Retry-After"));
        coolDown(retryAfter > 0 ? retryAfter * 1000 : 4000 * (attempt + 1));
      } catch {
        lastError = new Error("MusicBrainz is busy or unreachable");
        coolDown(4000 * (attempt + 1));
      }
    }
    throw lastError;
  }

  // ---------- Our own search and discography files ----------
  // Built from the site's catalogue (build-charts.js writeLookupFiles) and served
  // by GitHub Pages, so search and artist pages don't need MusicBrainz, which
  // allows one request a second and answers 503 when busy. lookupNorm and
  // LOOKUP_SKIP must match build-charts.js.
  const LOOKUP_FOLD = { "œ": "oe", "æ": "ae", "ø": "o", "ß": "ss", "ı": "i", "ł": "l", "đ": "d", "þ": "th", "&": " and ", "$": "s" };
  const lookupNorm = s => String(s || "").toLowerCase().replace(/[œæøßıłđþ&$]/g, c => LOOKUP_FOLD[c]).normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").replace(/['’`.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const LOOKUP_SKIP = new Set(["the", "and", "of", "a", "an", "in", "to", "on", "for", "de", "la", "le", "el", "les", "los"]);
  const lookupFiles = new Map();
  function lookupFile(path) {
    if (!lookupFiles.has(path)) {
      const p = fetch(path, { cache: "no-cache" }).then(res => res.status === 404 ? null : res.ok ? res.json() : Promise.reject(new Error(`couldn't load ${path}`)));
      p.catch(() => lookupFiles.delete(path));
      lookupFiles.set(path, p);
    }
    return lookupFiles.get(path);
  }
  const asGroup = (id, title, date, artistId, credit) => ({
    id, title, "first-release-date": date ? String(date) : "", "primary-type": "Album", "secondary-types": [],
    "artist-credit": [{ name: credit, artist: { id: artistId } }], local: true,
  });

  // Artists and albums from our files whose words start with every word typed.
  // Null when the query has no word to look up or the files can't be reached
  // (then MusicBrainz is asked instead).
  async function localSearch(q) {
    const words = lookupNorm(q).split(" ").filter(Boolean);
    const keys = [...new Set(words.filter(w => w.length >= 2 && !LOOKUP_SKIP.has(w)).map(w => w.slice(0, 3)))].slice(0, 4);
    if (!keys.length) return null;
    let files;
    try { files = await Promise.all(keys.map(k => lookupFile(`data/search/${k}.json`))); } catch { return null; }
    const has = text => { const tw = lookupNorm(text).split(" "); return words.every(w => tw.some(t => t.startsWith(w))); };
    const whole = lookupNorm(q);
    const artists = new Map(), albums = new Map();
    for (const f of files.filter(Boolean)) {
      for (const [id, name, pop, count] of f.a) if (!artists.has(id) && has(name)) artists.set(id, { id, name, pop, albumCount: count, local: true });
      for (const [id, title, year, ai, pop, credit] of f.r) {
        const [artistId, artistName] = f.a[ai];
        if (!albums.has(id) && has(`${title} ${credit || artistName}`)) albums.set(id, { ...asGroup(id, title, year, artistId, credit || artistName), pop, exact: lookupNorm(title) === whole });
      }
    }
    const order = (x, y) => (y.exact - x.exact) || (y.pop - x.pop);
    for (const a of artists.values()) a.exact = lookupNorm(a.name) === whole;
    return { artists: [...artists.values()].sort(order), albums: [...albums.values()].sort(order).slice(0, 30) };
  }

  // An artist and their studio albums from our files, or null if we don't have them.
  async function localArtist(id) {
    const shard = await lookupFile(`data/artists/${String(id).slice(0, 2)}.json`).catch(() => null);
    const entry = shard?.[id];
    if (!entry) return null;
    const [name, list] = entry;
    return { artist: { id, name, local: true }, groups: list.map(([aid, title, date, credit]) => asGroup(aid, title, date, id, credit || name)) };
  }

  // Artists seen in search results are saved, so opening one (now or after a
  // refresh) doesn't need another request.
  function rememberArtist(artist) {
    if (artist?.id) writeCache("artist:" + artist.id, artist);
  }

  // Escape Lucene special characters so user input can't break the query.
  const escape = q => q.replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, "\\$1");

  async function searchArtists(q) {
    const data = await get("/artist", { query: escape(q), limit: 20 });
    const artists = data.artists || [];
    artists.forEach(rememberArtist);
    return artists;
  }

  async function searchAlbums(q) {
    const data = await get("/release-group", {
      query: `releasegroup:(${escape(q)}) AND (primarytype:album OR primarytype:ep)`,
      limit: 30,
    });
    return data["release-groups"] || [];
  }

  async function getArtist(id, opts) {
    const known = readCache("artist:" + id);
    if (known) return known;
    const artist = await get(`/artist/${id}`, {}, opts);
    rememberArtist(artist);
    return artist;
  }

  // All albums and EPs credited to an artist (paged, capped at 500).
  // onPage(soFar, done) is called after each page, so a big discography can
  // show its first hundred straight away.
  const discoInFlight = new Map();
  function getDiscography(id, onPage, opts) {
    if (!discoInFlight.has(id)) {
      const pages = [];
      const run = (async () => {
        const all = [];
        let offset = 0, total = Infinity;
        while (offset < total && offset < 500) {
          const data = await get("/release-group", { artist: id, type: "album|ep", limit: 100, offset }, opts);
          const page = data["release-groups"] || [];
          all.push(...page);
          total = data["release-group-count"] ?? all.length;
          const done = !page.length || all.length >= Math.min(total, 500);
          pages.forEach(f => f(all.slice(), done));
          if (!page.length) break;
          offset += page.length;
        }
        return all;
      })();
      run.pages = pages;
      discoInFlight.set(id, run);
      run.catch(() => discoInFlight.delete(id));
    }
    const run = discoInFlight.get(id);
    if (onPage) run.pages.push(onPage);
    return run;
  }
  // Start loading an artist's discography before it's opened (search results,
  // a finger landing on an artist), so the page is ready or nearly.
  // Only the first page (up to 100 albums), at background priority; opening the
  // artist then finds it cached and fetches any further pages as usual.
  const prefetchArtist = async id => {
    if (discoInFlight.has(id)) return;
    if (await localArtist(id)) return; // ours loads instantly; MusicBrainz fills in once the page is open
    get("/release-group", { artist: id, type: "album|ep", limit: 100, offset: 0 }, { background: true }).catch(() => {});
  };

  function getAlbum(id) {
    return get(`/release-group/${id}`, { inc: "artist-credits+releases" });
  }

  // The album and its tracklist in one request (one rate-limit slot instead of
  // two): the album's releases, each with its release group and tracks. The
  // earliest official release gives the tracklist. Returns { rg, release } in
  // the same shapes getAlbum and getRelease give.
  async function getAlbumWithTracks(id, opts) {
    const data = await get("/release", { "release-group": id, inc: "artist-credits+release-groups+recordings", limit: 25 }, opts);
    const releases = (data.releases || []).slice().sort((x, y) =>
      ((x.status === "Official" ? "0" : "1") + (x.date || "9999")).localeCompare((y.status === "Official" ? "0" : "1") + (y.date || "9999")));
    if (!releases.length) throw new Error("no releases");
    const first = releases[0], group = first["release-group"] || {};
    const rg = {
      id,
      title: group.title || first.title,
      "primary-type": group["primary-type"],
      "secondary-types": group["secondary-types"] || [],
      "first-release-date": group["first-release-date"] || first.date || "",
      "artist-credit": group["artist-credit"] || first["artist-credit"],
      releases: releases.map(r => ({ id: r.id, title: r.title, status: r.status, date: r.date })),
    };
    return { rg, release: first };
  }

  function getRelease(id) {
    return get(`/release/${id}`, { inc: "recordings" });
  }

  function coverUrl(releaseGroupId, size = 250) {
    return `${CAA}/release-group/${releaseGroupId}/front-${size}`;
  }

  return { localSearch, localArtist, searchArtists, searchAlbums, getArtist, getDiscography, prefetchArtist, getAlbum, getAlbumWithTracks, getRelease, coverUrl };
})();
