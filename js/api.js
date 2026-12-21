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

  async function getArtist(id) {
    const known = readCache("artist:" + id);
    if (known) return known;
    const artist = await get(`/artist/${id}`);
    rememberArtist(artist);
    return artist;
  }

  // All albums and EPs credited to an artist (paged, capped at 500).
  // onPage(soFar, done) is called after each page, so a big discography can
  // show its first hundred straight away.
  const discoInFlight = new Map();
  function getDiscography(id, onPage) {
    if (!discoInFlight.has(id)) {
      const pages = [];
      const run = (async () => {
        const all = [];
        let offset = 0, total = Infinity;
        while (offset < total && offset < 500) {
          const data = await get("/release-group", { artist: id, type: "album|ep", limit: 100, offset });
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
  const prefetchArtist = id => {
    if (discoInFlight.has(id)) return;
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

  return { searchArtists, searchAlbums, getArtist, getDiscography, prefetchArtist, getAlbum, getAlbumWithTracks, getRelease, coverUrl };
})();
