// Your listenography, saved in this browser's localStorage.
// Each entry is one album (MusicBrainz release group) you've listened to.
const Store = (() => {
  const KEY = "listenography:v1";

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY));
      if (data && typeof data.albums === "object") return data;
    } catch { /* fall through */ }
    return { albums: {} };
  }

  let data = load();

  function persist() {
    localStorage.setItem(KEY, JSON.stringify(data));
  }

  function clean(e) {
    const rating = e.rating == null || e.rating === "" ? null : Math.round(Number(e.rating));
    return {
      id: String(e.id),
      title: String(e.title || "Untitled"),
      artist: String(e.artist || "Unknown artist"),
      artistId: e.artistId ? String(e.artistId) : null,
      year: e.year ? String(e.year) : null,
      rating: rating >= 1 && rating <= 10 ? rating : null,
      review: String(e.review || ""),
      listenedOn: e.listenedOn || new Date().toLocaleDateString("en-CA"),
      loggedAt: e.loggedAt || new Date().toISOString(),
      updatedAt: e.updatedAt || new Date().toISOString(),
    };
  }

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

    remove(id) {
      delete data.albums[id];
      persist();
    },

    exportJson() {
      return JSON.stringify({ app: "listenography", version: 1, exportedAt: new Date().toISOString(), ...data }, null, 2);
    },

    // Merge an exported file into the current log; newer edits win.
    importJson(text) {
      const incoming = JSON.parse(text);
      if (!incoming || typeof incoming.albums !== "object") throw new Error("That file isn't a Listenography export.");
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
