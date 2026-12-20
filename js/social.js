// People: your profile, friends, finding users and your friends' activity.
//
// There are no accounts or server yet, so this is the one place that will
// talk to one. Every call that needs the server already returns a Promise,
// so the pages won't change when it arrives: only this file will.
//
// Until then your display name and friends list live in this browser, and
// searching finds no one (there is no one else to find yet). No made-up people.
const Social = (() => {
  const KEY = "listenography:social";

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && typeof d === "object") return { profile: { name: "" }, friends: [], ...d };
    } catch { /* fall through */ }
    return { profile: { name: "" }, friends: [] };
  }
  let data = load();
  const persist = () => localStorage.setItem(KEY, JSON.stringify(data));

  return {
    // Accounts open later; until then the friends parts show as "Opening soon".
    live: false,

    // ---- You ----
    profile: () => ({ ...data.profile }),
    setName(name) { data.profile.name = String(name || "").trim().slice(0, 40); persist(); },

    // ---- Finding people: resolves to [{ id, name, handle }] ----
    async searchUsers(query) { return []; },

    // ---- Friends ----
    isFriend: id => data.friends.includes(id),
    async friends() { return []; },
    // With accounts this sends a request the other person accepts.
    async addFriend(id) { if (!data.friends.includes(id)) { data.friends.push(id); persist(); } return true; },
    async removeFriend(id) { data.friends = data.friends.filter(f => f !== id); persist(); return true; },

    // ---- Friends' activity, newest first: [{ person, type, at, album, rating, starred, text }] ----
    async friendsActivity() { return []; },
  };
})();
