// 20-second song previews. Finds the album's most popular track on Deezer
// (free, no key; 30-second clips) and plays its first 20 seconds. Falls back
// to Apple's iTunes search when Deezer has nothing. Both are read with JSONP
// (a <script> tag), because neither allows ordinary cross-site requests.
// Only one preview plays at a time. Uses h() from app.js at call time.

const Preview = (() => {
  const SECONDS = 20;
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

  // Letters that don't lose their accent by Unicode rules ("Manœuvres",
  // "Bamyası"), and title symbols the stores spell out ("★" is Blackstar,
  // "Sign ☮ the Times" is "Sign O' the Times", "×" is Ed Sheeran's "x").
  const FOLD = { "œ": "oe", "æ": "ae", "ø": "o", "ß": "ss", "ı": "i", "ł": "l", "đ": "d", "þ": "th",
    "$": "s", "★": " blackstar ", "☮": " o ", "×": " x ", "÷": " divide " };
  // A dot inside a word joins it: "E•MO•TION" ~ "Emotion".
  const fold = s => String(s || "").replace(/[œæøßıłđþ$★☮×÷]/gi, c => FOLD[c.toLowerCase()] || c).replace(/(\p{L})[•·](?=\p{L})/gu, "$1");
  // A title wholly in brackets is the title itself: "[Led Zeppelin IV]", "(Moving)".
  const unwrap = s => String(s || "").replace(/^\s*[([]([^()[\]]+)[)\]]\s*$/, "$1");
  // "OK Computer (Remastered)" ~ "OK Computer": lower case, no accents, brackets or punctuation.
  // Initials close up ("Run‐D.M.C." ~ "Run DMC"), apostrophes go ("Mama’s" ~ "Mamas")
  // and short forms are spelt out ("Main St." ~ "Main Street").
  const norm = s => fold(unwrap(s)).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[([].*?[)\]]/g, " ").replace(/\b[a-z](?:\.[a-z])+\b\.?/g, m => m.replace(/\./g, ""))
    .replace(/['’‘`]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/\bst\b/g, "street").replace(/\bvol\b/g, "volume").replace(/\bpt\b/g, "part");
  // Same album: the same title, or the title plus only edition words
  // ("Abbey Road Remastered", "Rumours Deluxe Edition"). A bare prefix isn't
  // enough: "Elvis Presley's 50 Greatest Hits" is not the album "Elvis Presley".
  const EDITION = /^(?:(?:\d+(?:th|st|nd|rd)?|super|deluxe|expanded|remaster(?:ed)?|anniversary|edition|version|legacy|special|collectors?|bonus|tracks?|mono|stereo|mix|remix(?:ed)?|original|album|lp|reissue|and|the|of|from|year|years|\d{4}|s|de|luxe)\s*)+$/;
  // A leading "The" doesn't count ("The Traveling Wilburys, Vol. 1").
  // Also the same when only spaces differ ("beautifulgarbage"), or when the
  // words in brackets are part of the title on both sides ("Vol. 3: (The
  // Subliminal Verses)" ~ "Vol. 3 The Subliminal Verses").
  const sameAlbum = (a, b) => {
    const x = norm(a).replace(/^the /, ""), y = norm(b).replace(/^the /, "");
    if (!x || !y) return false;
    if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return true;
    const kept = s => norm(String(s || "").replace(/[()[\]]/g, " ")).replace(/^the /, "");
    if (kept(a) === kept(b)) return true;
    const [long, short] = x.length > y.length ? [x, y] : [y, x];
    return long.startsWith(short + " ") && EDITION.test(long.slice(short.length + 1));
  };
  // Same artist (a is the store's name, b ours): ours holds theirs as whole
  // words ("Duke Ellington" in "Duke Ellington • Charlie Mingus • Max Roach"),
  // theirs starts with ours or our main name ("Fela Kuti" for "Fẹla and Afrika
  // 70", but never "Speedy Justice" for "Justice"), or theirs skips a nickname
  // in ours ("Sam Cooke" for "Sam “Mr. Soul” Cooke", "Missy Elliott" for
  // "Missy Misdemeanor Elliott"): its words in order, from the same first word.
  const sameArtist = (a, b) => {
    const [x, y, m] = [a, b, mainArtist(b)].map(s => norm(s).replace(/^the /, ""));
    if (!x || !y) return false;
    if (` ${y} `.includes(` ${x} `) || `${x} `.startsWith(`${y} `) || (m && `${x} `.startsWith(`${m} `))
      || x.replace(/ /g, "") === y.replace(/ /g, "")) return true;
    const long = y.split(" "), short = x.split(" ");
    if (short.length < 2 || short[0] !== long[0]) return false;
    let i = 0;
    for (const w of long) if (w === short[i]) i++;
    return i === short.length;
  };
  // The main name in a long credit, for searching: "Frank Sinatra, orchestra
  // conducted by Nelson Riddle", "John Lennon / Plastic Ono Band", "Rufus
  // featuring Chaka Khan". With noNick, a nickname in quotes goes too.
  const mainArtist = (s, noNick) => String(s || "").replace(noNick ? /\s*[“"][^”"]*[”"]\s*/g : /[“”"]/g, " ")
    .split(/\s+(?:with|feat\.?|featuring|ft\.?|&|\+|and)\s+|\s*[/•·]\s*|,\s*(?=(?:his|her|the|orchestra|conducted|with)\b)/i)[0]
    .replace(/\s+/g, " ").trim();

  // Looser match for the fallback searches: the same title, or the same main
  // title when one side drops or rewords its subtitle ("Apocalypse 91…" for
  // "Apocalypse 91… The Enemy Strikes Black"). Never when the extra words
  // sound like a compilation, live record or soundtrack.
  const NOT_THE_ALBUM = /\b(hits|best|greatest|collection|anthology|essential|essentials|gold|platinum|singles|live|concert|tour|unplugged|sessions|demos|rarities|b sides|soundtrack|karaoke|tribute|covers|instrumentals?|vol|volume|box|set|story|years|introducing)\b/;
  const mainTitle = s => norm(String(s || "").split(/\s*(?::|\s[-–—]\s|\.\.\.|…|\/)\s*/)[0]);
  const looseAlbum = (a, b) => {
    if (sameAlbum(a, b)) return true;
    const ma = mainTitle(a), mb = mainTitle(b);
    if (NOT_THE_ALBUM.test(norm(a)) || NOT_THE_ALBUM.test(norm(b))) return false;
    if (ma && ma === mb && ma.length >= 4) return true; // shorter main titles are too short to trust alone
    // A guest named in one title only: "Blues Breakers With Eric Clapton" ~ "Blues Breakers".
    const ga = norm(noGuest(a)), gb = norm(noGuest(b));
    if (ga === gb && ga.includes(" ")) return true;
    // A translated title one letter apart: "Trans Europa Express" ~ "Trans-Europe Express".
    // Only for long words without numbers, so "Led Zeppelin II" never meets "III".
    const wa = norm(a).split(" "), wb = norm(b).split(" ");
    if (wa.length !== wb.length || wa.length < 2) return false;
    const diff = wa.filter((w, i) => w !== wb[i]);
    return diff.length === 1 && wa.every((w, i) => w === wb[i]
      || (w.length >= 5 && w.length === wb[i].length && !/\d/.test(w + wb[i]) && w.slice(0, -1) === wb[i].slice(0, -1)));
  };
  // A box set, live record or remix named in brackets: "(The Ultimate Collection)", "(Sam Wilkes Remix)".
  const boxed = s => { const t = norm(String(s || "").replace(/[()[\]]/g, " ")); return /\b(remix|mix)\b/.test(t) || NOT_THE_ALBUM.test(t); };
  const noGuest = s => String(s || "").replace(/\s+(?:with|featuring|feat\.?)\s+.*$/i, "");
  // One store's title may begin with the artist ("John Lennon/Plastic Ono Band"
  // for John Lennon's "Plastic Ono Band").
  const titled = (artist, title, want) => looseAlbum(title, want) || sameAlbum(`${artist} ${title}`, want);
  // Plain words for a free-text search: no brackets, punctuation or dots in initials.
  const plain = s => fold(unwrap(s)).replace(/[([].*?[)\]]/g, " ").replace(/\b\p{L}(?:\.\p{L})+\b\.?/gu, m => m.replace(/\./g, ""))
    .replace(/[^\p{L}\p{N}&'’ ]+/gu, " ").replace(/\s+/g, " ").trim();
  // The searches to try: the whole credit and title first, then the main artist,
  // then the main title (no subtitle).
  const searches = album => {
    const titles = [album.title, album.title.split(/\s*(?::|\s[-–—]\s|\.\.\.|…)\s*/)[0]];
    const artists = [album.artist, mainArtist(album.artist), mainArtist(album.artist, true)];
    return [...new Set(titles.flatMap(t => artists.map(a => `${plain(a)} ${plain(t)}`)))];
  };

  // The album's real songs (MusicBrainz, its first official release), so a
  // preview never plays a song from a same-named compilation or deluxe
  // edition ("Jailhouse Rock" on a store's "Elvis Presley" collection).
  // Null when the track list can't be had in time (REAL_WAIT_MS): then any match goes.
  // Waited for at most this long; the Deezer lookup runs at the same time.
  const REAL_WAIT_MS = 2000;
  const realCache = new Map(); // album id -> Promise<Set<song key> | null>
  const songKey = s => norm(String(s || "").split(/\s+[-–—]\s+/)[0]);
  function realSongs(album) {
    if (!realCache.has(album.id)) {
      const ask = typeof API !== "undefined" && API.getAlbumWithTracks ? API.getAlbumWithTracks(album.id) : Promise.reject();
      const p = Promise.race([ask, new Promise((_, no) => setTimeout(no, REAL_WAIT_MS))]).then(({ release }) => {
        const keys = new Set((release?.media || []).flatMap(m => m.tracks || []).map(t => songKey(t.title || t.recording?.title)).filter(Boolean));
        return keys.size ? keys : null;
      }).catch(() => null);
      realCache.set(album.id, p);
      p.then(k => { if (!k) realCache.delete(album.id); });
    }
    return realCache.get(album.id);
  }
  const onAlbum = (title, real) => !real || real.has(songKey(title));

  async function fromDeezer(album, real) {
    const q = `artist:"${album.artist}" album:"${album.title}"`;
    const res = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=50&output=jsonp`);
    const tracks = (res?.data || []).filter(t => t.preview && sameAlbum(t.album?.title, album.title) && sameArtist(t.artist?.name, album.artist) && onAlbum(t.title, real));
    tracks.sort((a, b) => (b.rank || 0) - (a.rank || 0)); // Deezer's popularity
    return tracks[0] ? { title: tracks[0].title, preview: tracks[0].preview } : null;
  }

  async function fromItunes(album, real) {
    const term = `${album.artist} ${album.title}`;
    const res = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=50`);
    const track = (res?.results || []).filter(t => t.previewUrl && sameAlbum(t.collectionName, album.title) && sameArtist(t.artistName, album.artist) && onAlbum(t.trackName, real))[0];
    return track ? { title: track.trackName, preview: track.previewUrl } : null;
  }

  // ---- Fallback: find the album itself, then its tracks ----
  // The searches above need the title written exactly as the store writes it.
  // When they miss, look for the album by plain words (whole title, then main
  // title) on Deezer's album search and Apple's album search, and take its
  // track list. Most popular track first where the service says.
  const looseCache = new Map(); // album id -> Promise<[{ title, preview, disc, pos }] | null>

  async function deezerAlbumSearch(album) {
    for (const q of searches(album)) {
      const res = await jsonp(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=25&output=jsonp`);
      // A single with a remix or live take in brackets isn't the album.
      const hits = (res?.data || []).filter(a => titled(a.artist?.name, a.title, album.title) && sameArtist(a.artist?.name, album.artist)
        && !(a.record_type === "single" && boxed(a.title)));
      // Prefer the exact title, then the album with the most tracks (the full edition),
      // but not a box set, live record or remix named in brackets.
      hits.sort((x, y) => (boxed(x.title) - boxed(y.title)) || (sameAlbum(y.title, album.title) - sameAlbum(x.title, album.title)) || ((y.nb_tracks || 0) - (x.nb_tracks || 0)));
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
    for (const term of searches(album)) {
      const res = await jsonp(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=50`);
      const hits = (res?.results || []).filter(r => r.collectionId && titled(r.artistName, r.collectionName, album.title) && sameArtist(r.artistName, album.artist));
      hits.sort((x, y) => (boxed(x.collectionName) - boxed(y.collectionName)) || (sameAlbum(y.collectionName, album.title) - sameAlbum(x.collectionName, album.title)) || ((y.trackCount || 0) - (x.trackCount || 0)));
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
      // Only songs on the album's real track list count.
      // The track list and Deezer's album search run side by side, not one after the other.
      const albumSearch = deezerAlbumSearch(album).catch(() => null);
      const p = realSongs(album).then(real => {
        const pick = tracks => bestOf((tracks || []).filter(t => onAlbum(t.title, real)));
        return albumSearch.then(pick)
          .then(t => t || fromDeezer(album, real).catch(() => null))
          .then(t => t || fromItunes(album, real).catch(() => null))
          .then(t => t || looseTracks(album).then(pick));
      });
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

  // "▶ 20s": the album's best-known track.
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

  // Cover fallback: when the Cover Art Archive is slow or has nothing, the
  // album's cover from Deezer, only for the same artist and title (edition
  // words aside). Remembered between visits; two look-ups at a time.
  const COVER_KEY = "coverFallback:v1";
  let coverStore = null;
  const covers = () => { if (!coverStore) { try { coverStore = JSON.parse(localStorage.getItem(COVER_KEY)) || {}; } catch { coverStore = {}; } } return coverStore; };
  const coverJobs = new Map(); // album id -> Promise<{ small, big } | null>
  const coverQueue = [];
  let coverBusy = 0;
  function pumpCovers() {
    while (coverBusy < 2 && coverQueue.length) {
      const job = coverQueue.shift();
      coverBusy++;
      job().finally(() => { coverBusy--; pumpCovers(); });
    }
  }
  async function lookUpCover(album) {
    for (const q of searches(album).slice(0, 2)) {
      const res = await jsonp(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=25&output=jsonp`).catch(() => null);
      const hits = (res?.data || []).filter(a => a.cover_medium && sameAlbum(a.title, album.title) && sameArtist(a.artist?.name, album.artist)
        && !(a.record_type === "single" && boxed(a.title)));
      hits.sort((x, y) => (boxed(x.title) - boxed(y.title)) || (sameAlbum(y.title, album.title) - sameAlbum(x.title, album.title)));
      if (hits.length) return { small: hits[0].cover_medium, big: hits[0].cover_xl || hits[0].cover_big || hits[0].cover_medium };
      if (!res) return undefined; // couldn't ask: try again another visit
    }
    return null;
  }
  function coverFor(album) {
    if (!album?.id || !album.title || !album.artist) return Promise.resolve(null);
    const saved = covers()[album.id];
    if (saved !== undefined) return Promise.resolve(saved);
    if (!coverJobs.has(album.id)) coverJobs.set(album.id, new Promise(resolve => {
      coverQueue.push(() => lookUpCover(album).then(found => {
        if (found !== undefined) {
          const all = covers(); all[album.id] = found;
          const ids = Object.keys(all); if (ids.length > 3000) for (const id of ids.slice(0, 500)) delete all[id];
          try { localStorage.setItem(COVER_KEY, JSON.stringify(all)); } catch {}
        }
        resolve(found || null);
      }, () => resolve(null)));
      pumpCovers();
    }));
    return coverJobs.get(album.id);
  }

  return { button, trackButton, stop: stopCurrent, coverFor };
})();
