// 15-second song previews. Finds the album's most popular track on Deezer
// (free, no key; 30-second clips) and plays its first 15 seconds. Falls back
// to Apple's iTunes search when Deezer has nothing. Both are read with JSONP
// (a <script> tag), because neither allows ordinary cross-site requests.
// Only one preview plays at a time. Uses h() from app.js at call time.

const Preview = (() => {
  const SECONDS = 15;
  const cache = new Map(); // album id -> Promise<{ title, preview } | null>
  let seq = 0;
  let playing = null;      // { audio, button, timer, stop }

  function jsonp(url, param = "callback", timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const name = `__listenographyPreview${++seq}`;
      const script = document.createElement("script");
      const done = () => { clearTimeout(timer); delete window[name]; script.remove(); };
      const timer = setTimeout(() => { done(); reject(new Error("timed out")); }, timeoutMs);
      window[name] = data => { done(); resolve(data); };
      script.onerror = () => { done(); reject(new Error("couldn't reach the preview service")); };
      script.src = `${url}${url.includes("?") ? "&" : "?"}${param}=${name}`;
      document.head.append(script);
    });
  }

  // "OK Computer (Remastered)" ~ "OK Computer": lower case, no accents, brackets or punctuation.
  const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[([].*?[)\]]/g, " ").replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
  // Same album: the same title, or the title plus only edition words
  // ("Abbey Road Remastered", "Rumours Deluxe Edition"). A bare prefix isn't
  // enough: "Elvis Presley's 50 Greatest Hits" is not the album "Elvis Presley".
  const EDITION = /^(?:(?:\d+(?:th|st|nd|rd)?|super|deluxe|expanded|remaster(?:ed)?|anniversary|edition|version|legacy|special|collector s|bonus|tracks?|mono|stereo|mix|remix(?:ed)?|original|album|lp|reissue|and|the|of|from|year|years|\d{4}|s|de|luxe)\s*)+$/;
  const sameAlbum = (a, b) => {
    const x = norm(a), y = norm(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const [long, short] = x.length > y.length ? [x, y] : [y, x];
    return long.startsWith(short + " ") && EDITION.test(long.slice(short.length + 1));
  };
  const sameArtist = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

  // Looser match for the fallback searches: the same title, or the same main
  // title when one side drops or rewords its subtitle ("Apocalypse 91…" for
  // "Apocalypse 91… The Enemy Strikes Black"). Never when the extra words
  // sound like a compilation, live record or soundtrack.
  const NOT_THE_ALBUM = /\b(hits|best|greatest|collection|anthology|essential|essentials|gold|platinum|singles|live|concert|tour|unplugged|sessions|demos|rarities|b sides|soundtrack|karaoke|tribute|covers|instrumentals?|vol|volume|box|set|story|years|introducing)\b/;
  const mainTitle = s => norm(String(s || "").split(/\s*(?::|\s[-–—]\s|\.\.\.|…|\/)\s*/)[0]);
  const looseAlbum = (a, b) => {
    if (sameAlbum(a, b)) return true;
    const ma = mainTitle(a), mb = mainTitle(b);
    if (!ma || ma !== mb || ma.length < 4) return false; // too short to trust alone
    return !NOT_THE_ALBUM.test(norm(a)) && !NOT_THE_ALBUM.test(norm(b));
  };
  // Plain words for a free-text search: no brackets or punctuation.
  const plain = s => String(s || "").replace(/[([].*?[)\]]/g, " ").replace(/[^\p{L}\p{N}&'’ ]+/gu, " ").replace(/\s+/g, " ").trim();

  async function fromDeezer(album) {
    const q = `artist:"${album.artist}" album:"${album.title}"`;
    const res = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=50&output=jsonp`);
    const tracks = (res?.data || []).filter(t => t.preview && sameAlbum(t.album?.title, album.title) && sameArtist(t.artist?.name, album.artist));
    tracks.sort((a, b) => (b.rank || 0) - (a.rank || 0)); // Deezer's popularity
    return tracks[0] ? { title: tracks[0].title, preview: tracks[0].preview } : null;
  }

  async function fromItunes(album) {
    const term = `${album.artist} ${album.title}`;
    const res = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=50`);
    const track = (res?.results || []).find(t => t.previewUrl && sameAlbum(t.collectionName, album.title) && sameArtist(t.artistName, album.artist));
    return track ? { title: track.trackName, preview: track.previewUrl } : null;
  }

  // ---- Fallback: find the album itself, then its tracks ----
  // The searches above need the title written exactly as the store writes it.
  // When they miss, look for the album by plain words (whole title, then main
  // title) on Deezer's album search and Apple's album search, and take its
  // track list. Most popular track first where the service says.
  const looseCache = new Map(); // album id -> Promise<[{ title, preview, disc, pos }] | null>

  async function deezerAlbumSearch(album) {
    const queries = [...new Set([`${plain(album.artist)} ${plain(album.title)}`, `${plain(album.artist)} ${plain(album.title.split(/\s*(?::|\s[-–—]\s|\.\.\.|…)\s*/)[0])}`])];
    for (const q of queries) {
      const res = await jsonp(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=25&output=jsonp`);
      const hits = (res?.data || []).filter(a => looseAlbum(a.title, album.title) && sameArtist(a.artist?.name, album.artist));
      // Prefer the exact title, then the album with the most tracks (the full edition).
      hits.sort((x, y) => (sameAlbum(y.title, album.title) - sameAlbum(x.title, album.title)) || ((y.nb_tracks || 0) - (x.nb_tracks || 0)));
      for (const hit of hits.slice(0, 2)) {
        const list = await jsonp(`https://api.deezer.com/album/${hit.id}/tracks?limit=200&output=jsonp`).catch(() => null);
        const tracks = (list?.data || []).filter(t => t.preview)
          .map(t => ({ title: t.title, preview: t.preview, disc: t.disk_number || 1, pos: t.track_position, rank: t.rank || 0 }));
        if (tracks.length) return tracks;
      }
    }
    return null;
  }

  async function itunesAlbumSearch(album) {
    const terms = [...new Set([`${plain(album.artist)} ${plain(album.title)}`, `${plain(album.artist)} ${plain(album.title.split(/\s*(?::|\s[-–—]\s|\.\.\.|…)\s*/)[0])}`])];
    for (const term of terms) {
      const res = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=50`);
      const hits = (res?.results || []).filter(r => r.collectionId && looseAlbum(r.collectionName, album.title) && sameArtist(r.artistName, album.artist));
      hits.sort((x, y) => (sameAlbum(y.collectionName, album.title) - sameAlbum(x.collectionName, album.title)) || ((y.trackCount || 0) - (x.trackCount || 0)));
      for (const hit of hits.slice(0, 2)) {
        const list = await jsonp(`https://itunes.apple.com/lookup?id=${hit.collectionId}&entity=song&limit=200`).catch(() => null);
        const tracks = (list?.results || []).filter(t => t.wrapperType === "track" && t.previewUrl)
          .map(t => ({ title: t.trackName, preview: t.previewUrl, disc: t.discNumber || 1, pos: t.trackNumber, rank: 0 }));
        if (tracks.length) return tracks;
      }
    }
    return null;
  }

  function looseTracks(album) {
    if (!looseCache.has(album.id)) {
      const p = deezerAlbumSearch(album).catch(() => null).then(t => t || itunesAlbumSearch(album).catch(() => null));
      looseCache.set(album.id, p);
      p.then(t => { if (!t) looseCache.delete(album.id); });
    }
    return looseCache.get(album.id);
  }
  const bestOf = tracks => {
    if (!tracks?.length) return null;
    const top = tracks.reduce((b, t) => (t.rank > b.rank ? t : b), tracks[0]);
    return { title: top.title, preview: top.preview };
  };

  const albumKnown = new Map(); // album id -> { title, preview } once found
  function find(album) {
    if (!cache.has(album.id)) {
      // Deezer's album search first: its exact artist:/album: search has
      // started returning nothing for many albums (even Nevermind).
      const p = deezerAlbumSearch(album).catch(() => null).then(bestOf)
        .then(t => t || fromDeezer(album).catch(() => null))
        .then(t => t || fromItunes(album).catch(() => null))
        .then(t => t || looseTracks(album).then(bestOf));
      p.then(t => { if (t) albumKnown.set(album.id, t); });
      cache.set(album.id, p);
    }
    return cache.get(album.id);
  }

  function stopCurrent() {
    if (playing) playing.stop();
  }

  // ---- Every track of an album (for the tracklist's ▶ buttons) ----
  // One lookup per album brings back all its clips, so later taps on the same
  // album play at once.
  const albumTracksCache = new Map(); // album id -> Promise<[{ title, preview, disc, pos }] | null>

  async function deezerAlbumTracks(album) {
    const q = `artist:"${album.artist}" album:"${album.title}"`;
    const res = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=100&output=jsonp`);
    const hits = (res?.data || []).filter(t => sameAlbum(t.album?.title, album.title) && sameArtist(t.artist?.name, album.artist));
    // The search already returns the album's songs with their clips.
    const fromSearch = hits.filter(t => t.preview).map(t => ({ title: t.title, preview: t.preview, disc: null, pos: null }));
    // The album's own track list fills any gaps (and gives disc/position).
    let full = [];
    const albumId = hits.find(t => t.album?.id)?.album.id;
    if (albumId) {
      const list = await jsonp(`https://api.deezer.com/album/${albumId}/tracks?limit=200&output=jsonp`).catch(() => null);
      full = (list?.data || []).filter(t => t.preview)
        .map(t => ({ title: t.title, preview: t.preview, disc: t.disk_number || 1, pos: t.track_position }));
    }
    const tracks = [...full, ...fromSearch];
    return tracks.length ? tracks : null;
  }

  // Last resort for one song: search for it directly.
  async function deezerSong(album, title) {
    const q = `artist:"${album.artist}" track:"${title}"`;
    const res = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=25&output=jsonp`);
    const want = norm(title);
    const ok = (res?.data || []).filter(t => t.preview && sameArtist(t.artist?.name, album.artist) && norm(t.title).startsWith(want));
    const best = ok.find(t => sameAlbum(t.album?.title, album.title)) || ok[0];
    return best ? { title: best.title, preview: best.preview } : null;
  }

  async function itunesAlbumTracks(album) {
    const term = `${album.artist} ${album.title}`;
    const res = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=25`);
    const hit = (res?.results || []).find(r => r.collectionId && sameAlbum(r.collectionName, album.title) && sameArtist(r.artistName, album.artist));
    if (!hit) return null;
    const list = await jsonp(`https://itunes.apple.com/lookup?id=${hit.collectionId}&entity=song&limit=200`);
    const tracks = (list?.results || []).filter(t => t.wrapperType === "track" && t.previewUrl)
      .map(t => ({ title: t.trackName, preview: t.previewUrl, disc: t.discNumber || 1, pos: t.trackNumber }));
    return tracks.length ? tracks : null;
  }

  function albumTracks(album) {
    if (!albumTracksCache.has(album.id)) {
      const p = deezerAlbumSearch(album).catch(() => null)
        .then(t => t || deezerAlbumTracks(album).catch(() => null))
        .then(t => t || itunesAlbumTracks(album).catch(() => null))
        .then(t => t || looseTracks(album));
      albumTracksCache.set(album.id, p);
      p.then(t => { if (!t) albumTracksCache.delete(album.id); }); // let a later tap try again
    }
    return albumTracksCache.get(album.id);
  }

  // Matches a tracklist song to the service's version: same title (ignoring
  // "(Remastered 2009)" and the like), else the same disc and position.
  const known = new Map(); // "album id|title" -> { title, preview } once found
  async function findTrack(album, title, disc, pos, search = true) {
    const key = `${album.id}|${title}`;
    if (known.has(key)) return known.get(key);
    const tracks = await albumTracks(album);
    const want = norm(title);
    let hit = tracks && (tracks.find(t => norm(t.title) === want)
      || tracks.find(t => want && (norm(t.title).startsWith(want) || want.startsWith(norm(t.title))))
      || tracks.find(t => t.disc === disc && t.pos === pos && want.split(" ")[0] === norm(t.title).split(" ")[0]));
    if (!hit && search) hit = await deezerSong(album, title).catch(() => null);
    if (hit) known.set(key, hit);
    return hit || null;
  }
  // Warm the answer for one song so its tap can start the sound at once.
  function warmTrack(album, title, disc, pos) {
    findTrack(album, title, disc, pos, false).catch(() => {});
  }

  // ---- Playing ----
  // One shared <audio> element. Phones (Safari especially) only let a page
  // start sound straight from a tap, and the tracklist's lookup takes two
  // requests, so by the time the clip's address arrives the tap no longer
  // counts and play() is refused. Starting this element on a silent clip
  // during the tap unlocks it, so the real clip can then play on it.
  const SILENT = "data:audio/wav;base64,UklGRlEBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YS0BAACA" + "gICA".repeat(100); // a few ms of silence
  let audioEl = null;
  let taps = 0; // the latest tap wins
  function unlockAudio() {
    if (!audioEl) audioEl = new Audio();
    if (!audioEl.src || audioEl.src === SILENT) {
      audioEl.src = SILENT;
      audioEl.play().catch(() => {});
    }
    return audioEl;
  }

  // The spinning record shown while a clip plays.
  const record = () => h("span", { class: "spin-record", "aria-hidden": "true" });

  // A button that plays SECONDS of what getTrack() finds; tap again to stop.
  function player(btn, label, idleText, getTrack, { showTitle, noneTitle, getReady }) {
    const idleTitle = btn.title;
    const reset = text => { label.textContent = text || idleText; btn.classList.remove("playing"); btn.disabled = false; btn.title = idleTitle; };
    btn.addEventListener("click", async e => {
      e.preventDefault();
      e.stopPropagation();
      if (playing?.button === btn) { stopCurrent(); return; }
      stopCurrent();
      const tap = ++taps;
      // If the clip is already known, play it straight away inside the tap:
      // phones only allow sound that starts directly from a tap. Otherwise
      // unlock the player with silence now, then load the clip once found.
      const ready = getReady?.();
      const audio = ready ? (audioEl ||= new Audio()) : unlockAudio();
      if (ready) { audio.src = ready.preview; audio.play().catch(() => {}); }
      label.textContent = "…";
      btn.disabled = true;
      const track = ready || await getTrack();
      if (tap !== taps) { reset(); return; } // another tap (or leaving the page) came since
      if (!track) { reset(showTitle ? "No preview" : "–"); btn.disabled = true; btn.title = noneTitle; return; }

      let left = SECONDS;
      const session = {
        audio, button: btn, timer: null,
        stop() {
          clearInterval(session.timer);
          audio.removeEventListener("ended", onEnded);
          audio.pause();
          if (playing === session) playing = null;
          reset();
        },
      };
      const onEnded = () => session.stop();
      playing = session;
      btn.disabled = false;
      btn.classList.add("playing");
      btn.title = `Playing “${track.title}”. Tap to stop.`;
      label.replaceChildren(record(), ...(showTitle ? [" ", track.title] : []));
      if (!ready) audio.src = track.preview;
      audio.addEventListener("ended", onEnded);
      try {
        await audio.play();
      } catch (err) {
        if (playing !== session) return; // stopped while starting
        session.stop();
        reset(showTitle ? "Can't play" : "▶");
        btn.title = "Couldn't play this preview. Tap to try again.";
        console.warn("Preview couldn't play:", err);
        return;
      }
      if (playing !== session) return;
      session.timer = setInterval(() => {
        left -= 1;
        if (left <= 0 || audio.ended) session.stop();
      }, 1000);
    });
    return btn;
  }

  // "▶ 15s": the album's best-known track.
  function button(album) {
    const label = h("span", null, `▶ ${SECONDS}s`);
    const btn = h("button", { type: "button", class: "btn small secondary preview-btn", title: `Play ${SECONDS} seconds of “${album.title}”` }, label);
    return player(btn, label, `▶ ${SECONDS}s`, () => find(album), { showTitle: true, noneTitle: "No preview found for this album", getReady: () => albumKnown.get(album.id) });
  }

  // A small ▶ for one song in the tracklist.
  function trackButton(album, title, disc, pos) {
    const label = h("span", null, "▶");
    const btn = h("button", { type: "button", class: "track-play", title: `Play ${SECONDS} seconds of “${title}”`, "aria-label": `Play ${SECONDS} seconds of “${title}”` }, label);
    // Look the album up as soon as the tracklist shows (once per album), so a
    // tap usually plays straight away.
    albumTracks(album).then(t => { if (t) warmTrack(album, title, disc, pos); });
    return player(btn, label, "▶", () => findTrack(album, title, disc, pos), { showTitle: false, noneTitle: "No preview found for this track", getReady: () => known.get(`${album.id}|${title}`) });
  }

  // Leaving the page stops the music.
  window.addEventListener("hashchange", () => { taps++; stopCurrent(); });

  return { button, trackButton, stop: stopCurrent };
})();
