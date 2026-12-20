// Your listenography, saved in this browser's localStorage.
// Each entry is one album (MusicBrainz release group) you've listened to.
const Store = (() => {
  const KEY = "listenography:v1";

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY));
      if (data && typeof data.albums === "object") return upgrade(data);
    } catch { /* fall through */ }
    return { version: 2, albums: {} };
  }

  // Version 1 rated out of 10; version 2 uses 1 to 5 hearts (9/10 becomes 5, 6/10 becomes 3).
  function upgrade(d) {
    if ((d.version || 1) < 2) {
      for (const e of Object.values(d.albums)) if (e && e.rating != null && e.rating !== "") e.rating = Math.ceil(Number(e.rating) / 2);
      d.version = 2;
    }
    for (const [id, e] of Object.entries(d.albums)) {
      if (e && (e.id || id)) d.albums[id] = clean({ id, ...e }); else delete d.albums[id];
    }
    return d;
  }

  let data = load();
  persist();

  function persist() {
    localStorage.setItem(KEY, JSON.stringify(data));
  }

  function clean(e) {
    const rating = e.rating == null || e.rating === "" ? null : Math.round(Number(e.rating) * 2) / 2; // half hearts allowed
    return {
      id: String(e.id),
      title: String(e.title || "Untitled"),
      artist: String(e.artist || "Unknown artist"),
      artistId: e.artistId ? String(e.artistId) : null,
      year: e.year ? String(e.year) : null,
      rating: rating >= 0.5 && rating <= 5 ? rating : null,
      starred: !!e.starred,
      favTracks: Array.isArray(e.favTracks) ? [...new Set(e.favTracks.map(String))] : [],
      review: String(e.review || ""),
      listenedOn: e.listenedOn || new Date().toLocaleDateString("en-CA"),
      loggedAt: e.loggedAt || new Date().toISOString(),
      updatedAt: e.updatedAt || new Date().toISOString(),
    };
  }

  const pick = a => ({ id: a.id, title: a.title, artist: a.artist, artistId: a.artistId, year: a.year });

  return {
    get: id => data.albums[id] || null,
    all: () => Object.values(data.albums),
    has: id => id in data.albums,

    save(entry) {
      const existing = data.albums[entry.id];
      data.albums[entry.id] = clean({
        ...existing,
        ...entry,
        loggedAt: existing?.loggedAt,
        updatedAt: new Date().toISOString(),
      });
      persist();
    },

    // Stars can be given without logging first: starring logs the album as listened.
    toggleStar(album) {
      const e = data.albums[album.id];
      this.save({ ...pick(album), ...e, starred: !e?.starred });
      return data.albums[album.id].starred;
    },

    toggleTrack(album, title) {
      const e = data.albums[album.id];
      const set = new Set(e?.favTracks || []);
      set.has(title) ? set.delete(title) : set.add(title);
      this.save({ ...pick(album), ...e, favTracks: [...set] });
      return set.has(title);
    },

    remove(id) {
      delete data.albums[id];
      persist();
    },

    exportJson() {
      return JSON.stringify({ app: "listenography", version: 2, exportedAt: new Date().toISOString(), ...data }, null, 2);
    },

    // Merge an exported file into the current log; newer edits win.
    importJson(text) {
      const incoming = JSON.parse(text);
      if (!incoming || typeof incoming.albums !== "object") throw new Error("That file isn't a Listenography export.");
      upgrade(incoming);
      let count = 0;
      for (const e of Object.values(incoming.albums)) {
        if (!e || !e.id) continue;
        const mine = data.albums[e.id];
        if (!mine || (e.updatedAt || "") > (mine.updatedAt || "")) {
          data.albums[e.id] = clean(e);
          count++;
        }
      }
      persist();
      return count;
    },
  };
})();
