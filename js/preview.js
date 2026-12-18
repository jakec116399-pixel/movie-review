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
  const sameAlbum = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x)); };
  const sameArtist = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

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

  function find(album) {
    if (!cache.has(album.id)) {
      const p = fromDeezer(album).catch(() => null).then(t => t || fromItunes(album).catch(() => null));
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
    const res = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=50&output=jsonp`);
    const hit = (res?.data || []).find(t => t.album?.id && sameAlbum(t.album.title, album.title) && sameArtist(t.artist?.name, album.artist));
    if (!hit) return null;
    const list = await jsonp(`https://api.deezer.com/album/${hit.album.id}/tracks?limit=200&output=jsonp`);
    const tracks = (list?.data || []).filter(t => t.preview)
      .map(t => ({ title: t.title, preview: t.preview, disc: t.disk_number || 1, pos: t.track_position }));
    return tracks.length ? tracks : null;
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
      const p = deezerAlbumTracks(album).catch(() => null).then(t => t || itunesAlbumTracks(album).catch(() => null));
      albumTracksCache.set(album.id, p);
      p.then(t => { if (!t) albumTracksCache.delete(album.id); }); // let a later tap try again
    }
    return albumTracksCache.get(album.id);
  }

  // Matches a tracklist song to the service's version: same title (ignoring
  // "(Remastered 2009)" and the like), else the same disc and position.
  async function findTrack(album, title, disc, pos) {
    const tracks = await albumTracks(album);
    if (!tracks) return null;
    const want = norm(title);
    return tracks.find(t => norm(t.title) === want)
      || tracks.find(t => want && (norm(t.title).startsWith(want) || want.startsWith(norm(t.title))))
      || tracks.find(t => t.disc === disc && t.pos === pos && want.split(" ")[0] === norm(t.title).split(" ")[0])
      || null;
  }

  // ---- Playing ----
  // A button that plays SECONDS of what getTrack() finds; tap again to stop.
  function player(btn, label, idleText, getTrack, { showTitle, noneTitle }) {
    const reset = text => { label.textContent = text || idleText; btn.classList.remove("playing"); btn.disabled = false; };
    btn.addEventListener("click", async e => {
      e.preventDefault();
      e.stopPropagation();
      if (playing?.button === btn) { stopCurrent(); return; }
      stopCurrent();
      label.textContent = "…";
      btn.disabled = true;
      const track = await getTrack();
      if (!track) { reset(showTitle ? "No preview" : "–"); btn.disabled = true; btn.title = noneTitle; return; }

      const audio = new Audio(track.preview);
      let left = SECONDS;
      const session = {
        audio, button: btn, timer: null,
        stop() {
          clearInterval(session.timer);
          audio.pause();
          audio.removeAttribute("src");
          if (playing === session) playing = null;
          reset();
        },
      };
      playing = session;
      btn.disabled = false;
      btn.classList.add("playing");
      btn.title = `Playing “${track.title}”. Tap to stop.`;
      label.textContent = showTitle ? `■ ${track.title}` : "■";
      try {
        await audio.play();
      } catch {
        session.stop();
        reset(showTitle ? "Can't play" : "–");
        return;
      }
      session.timer = setInterval(() => {
        left -= 1;
        if (left <= 0 || audio.ended) session.stop();
      }, 1000);
      audio.addEventListener("ended", () => session.stop());
    });
    return btn;
  }

  // "▶ 15s": the album's best-known track.
  function button(album) {
    const label = h("span", null, `▶ ${SECONDS}s`);
    const btn = h("button", { type: "button", class: "btn small secondary preview-btn", title: `Play ${SECONDS} seconds of “${album.title}”` }, label);
    return player(btn, label, `▶ ${SECONDS}s`, () => find(album), { showTitle: true, noneTitle: "No preview found for this album" });
  }

  // A small ▶ for one song in the tracklist.
  function trackButton(album, title, disc, pos) {
    const label = h("span", null, "▶");
    const btn = h("button", { type: "button", class: "track-play", title: `Play ${SECONDS} seconds of “${title}”`, "aria-label": `Play ${SECONDS} seconds of “${title}”` }, label);
    return player(btn, label, "▶", () => findTrack(album, title, disc, pos), { showTitle: false, noneTitle: "No preview found for this track" });
  }

  // Leaving the page stops the music.
  window.addEventListener("hashchange", stopCurrent);

  return { button, trackButton, stop: stopCurrent };
})();
