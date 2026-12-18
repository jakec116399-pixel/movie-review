// 10-second song previews. Finds the album's most popular track on Deezer
// (free, no key; 30-second clips) and plays its first 10 seconds. Falls back
// to Apple's iTunes search when Deezer has nothing. Both are read with JSONP
// (a <script> tag), because neither allows ordinary cross-site requests.
// Only one preview plays at a time. Uses h() from app.js at call time.

const Preview = (() => {
  const SECONDS = 10;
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

  // A small "▶ 10s" button. Tap to play the album's best-known track for 10
  // seconds; tap again to stop.
  function button(album) {
    const label = h("span", null, `▶ ${SECONDS}s`);
    const btn = h("button", { type: "button", class: "btn small secondary preview-btn", title: `Play ${SECONDS} seconds of “${album.title}”` }, label);
    const reset = text => { label.textContent = text || `▶ ${SECONDS}s`; btn.classList.remove("playing"); btn.disabled = false; };

    btn.addEventListener("click", async e => {
      e.preventDefault();
      e.stopPropagation();
      if (playing?.button === btn) { stopCurrent(); return; }
      stopCurrent();
      label.textContent = "…";
      btn.disabled = true;
      const track = await find(album);
      if (!track) { reset("No preview"); btn.disabled = true; btn.title = "No preview found for this album"; return; }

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
      label.textContent = `■ ${track.title}`;
      try {
        await audio.play();
      } catch {
        session.stop();
        reset("Can't play");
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

  // Leaving the page stops the music.
  window.addEventListener("hashchange", stopCurrent);

  return { button, stop: stopCurrent };
})();
