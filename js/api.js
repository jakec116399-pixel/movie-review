// MusicBrainz + Cover Art Archive client.
// MusicBrainz asks for at most ~1 request per second, so requests are queued.
const API = (() => {
  const MB = "https://musicbrainz.org/ws/2";
  const CAA = "https://coverartarchive.org";
  const GAP_MS = 1000;

  const memCache = new Map();
  let queue = Promise.resolve();
  let lastRequest = 0;

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function waitTurn() {
    const turn = queue.then(async () => {
      const wait = lastRequest + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequest = Date.now();
    });
    queue = turn.catch(() => {});
    return turn;
  }

  async function get(path, params = {}) {
    const url = new URL(MB + path);
    for (const [k, v] of Object.entries({ ...params, fmt: "json" })) url.searchParams.set(k, v);
    const key = url.toString();

    if (memCache.has(key)) return memCache.get(key);
    const stored = sessionStorage.getItem("mb:" + key);
    if (stored) {
      const data = JSON.parse(stored);
      memCache.set(key, Promise.resolve(data));
      return data;
    }

    // Share one in-flight request between callers asking for the same URL.
    const promise = fetchWithRetry(key).then(data => {
      try { sessionStorage.setItem("mb:" + key, JSON.stringify(data)); } catch { /* storage full */ }
      return data;
    });
    memCache.set(key, promise);
    promise.catch(() => memCache.delete(key));
    return promise;
  }

  // MusicBrainz answers "slow down" with 503, often without CORS headers, which
  // the browser reports as a network error. Retry those with growing waits.
  async function fetchWithRetry(url, tries = 4) {
    let lastError;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) await sleep(1500 * attempt);
      await waitTurn();
      try {
        const res = await fetch(url, { headers: { Accept: "application/json" } });
        if (res.ok) return await res.json();
        lastError = new Error(`MusicBrainz returned ${res.status}`);
        if (res.status !== 429 && res.status < 500) break; // e.g. 404: retrying won't help
      } catch {
        lastError = new Error("MusicBrainz is busy or unreachable");
      }
    }
    throw lastError;
  }

  // Artists seen in search results, so opening one doesn't need another request.
  const knownArtists = new Map();
  function rememberArtist(artist) {
    if (artist?.id) knownArtists.set(artist.id, artist);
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
    if (knownArtists.has(id)) return knownArtists.get(id);
    const artist = await get(`/artist/${id}`);
    rememberArtist(artist);
    return artist;
  }

  // All albums and EPs credited to an artist (paged, capped at 500).
  async function getDiscography(id) {
    const all = [];
    let offset = 0, total = Infinity;
    while (offset < total && offset < 500) {
      const data = await get("/release-group", { artist: id, type: "album|ep", limit: 100, offset });
      const page = data["release-groups"] || [];
      all.push(...page);
      total = data["release-group-count"] ?? all.length;
      if (!page.length) break;
      offset += page.length;
    }
    return all;
  }

  function getAlbum(id) {
    return get(`/release-group/${id}`, { inc: "artist-credits+releases" });
  }

  function getRelease(id) {
    return get(`/release/${id}`, { inc: "recordings" });
  }

  function coverUrl(releaseGroupId, size = 250) {
    return `${CAA}/release-group/${releaseGroupId}/front-${size}`;
  }

  return { searchArtists, searchAlbums, getArtist, getDiscography, getAlbum, getRelease, coverUrl };
})();
