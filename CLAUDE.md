# I ♥ Music: what this site is for

Read this before changing anything. **RULES.md** has every rule in one place, checked against the code: use it instead of re-reading the code. Every design, copy and feature decision should come back to it.

## The heart of the site

**I love music, not I rate music.** Sites like Letterboxd, RateYourMusic and Album of the Year are built
around rating and critiquing. This site is their friendly competitor: a place to **appreciate** music
rather than pick it apart. People still have opinions (hearts, favourites, notes), and that's fine;
judging just isn't the point. No snobbery, no gatekeeping.

It's a place where people come to:
- **appreciate** music, the albums they love and the ones they're just meeting
- **discover** new music, year by year and genre by genre
- **learn** about music and its history: where an album came from, its influence, how it fits its time
- **catalogue** what they've listened to, as a personal record of their listening

## What that means in practice

- **Appreciation over judgement.** Copy celebrates albums. No "overrated", no snark.
- **Logging is remembering.** 0.5 to 5 hearts in half steps (never a score out of 10), a star for favourite albums and
  favourite tracks, and a few words on what it meant to you.
- **Charts are a way in**, a guided crate-dig rather than a league table. **One score orders every chart** (year charts,
  their genre lists and all time; build-charts.js `scoreAlbum`), so two albums are in the same order on every page:
  best-of lists 40, critics 30 (percentile of the album's average among albums with 8+ reviews; fewer than 8 reviews = less weight, 1/8 per missing review, the rest going to lists/peaks/sales, in proportion to how far Longevity has faded in, the rest to a typical critic score), chart peaks 15
  (markets weighted by music-market size), certified sales 5 (none found = unknown, chart peaks take its share), I ♥ Music 10
  (hearts from the site's own listeners, `sources/community/hearts.json`; no hearts = 50/100; every album counts as if it had 5 extra 2.5-heart ratings, HEART_PRIOR).
  Longevity fades in with age: up to 5 years old critics 45, chart peaks 30, sales 15, I ♥ Music 10; full weights from 15; every weight moves evenly in between (RAMP_START/RAMP_END).
  Longevity (a percentile among albums on at least one list), critics, chart peaks and sales are percentiles across
  one pool (every album 10+ years old with 5+ reviews), so a thin year's #1 gets no lift. An album with fewer than 3 reviews can't be a chart's #1.
  ListenBrainz listener counts are collected but neither scored nor shown. Re-recordings (Taylor's Version) are left out. Aggregators (Metacritic, AnyDecentMusic?, Album of the Year…) never count as critic reviews. The Needle Drop's scores (sources/critics/needle-drop.json) count as one extra review each, rescaled to the other critics (addFixedReviews), never shown by name.
  Awards (all of them, Grammys included) only break genuine ties (within 0.3 points), the same way in every chart; no award adds points.
  Best-of lists come from articles' text and Accolades tables (Hall of Fame and Registry are shown, not scored),
  counted in full whenever published (the age fade-in is the only hindsight), a placing worth (1 + rank ÷ list span)^−0.75 (LIST_STEEPNESS, fitted against Acclaimed Music), each list counted once (editions averaged) (a list named only in a sentence's footnote counts if the sentence names the publication and a place; Pitchfork decade lists use their real editions; an undated Rolling Stone placing goes under the first edition after release). Articles that point at a reissue (Thriller 25, Bad 25) are redirected in build-charts.js `WIKIPEDIA_FIXES` (main lists only by default: LIST_SCOPE=major|all in build-charts.js). Year-end chart
  positions are collected (`yearEnd`) but not scored: only ~40% of articles have them.
- **All time** (`#/alltime`, `data/charts/alltime.json`, build-charts.js `allTimeChart`): top 100 of every album 10+ years old with
  5+ reviews that's in a year chart, by the same score. Album pages show "#N of all time" and the same bars: Longevity (best-of lists), Critics, Popularity (chart peaks and sales together, weighted as in the score), I ♥ Music; the honours and lists themselves are under Recognition.
- **Learning is part of loving.** About panels and honours spark curiosity, not show off.
- **Show, don't tell.** No instructions on the page: no "Try it", "How it works", "Step 1", "Click
  here", no explainer lines under charts. A button on a wall doesn't say "push this button". Demos are
  purely visual, with no captions.

## Design rules

- **Must not look "Claudy" or AI-made.** No emoji as icons, no generic coloured pills, no stock app
  look. It should feel like flicking through records in a shop: warm, crafted, original. Honours are
  set like small print on a record sleeve (spaced capitals, soft gold, thin rules).
- **Album covers are square.** No rounded corners on covers, ever.
- **Hearts are drawn and rounded** (the `heart()`/`hearts()` SVG helpers in app.js), never the pointy ♥ glyph.
- **Logo** ("Midnight", assets/logo.svg): black sleeve, white stacked "I / MU / SIC" in Bowlby One
  (as paths), a red heart tilted right behind the letters, and a record half out of the sleeve.
  **The vinyl is always black**, with a purple dot and close thin/thick rings. The search bar sits beside it.
- **The record motif** comes back in the UI: a playing preview turns into the spinning logo record
  (about 2s a turn), and "Listened" is marked with a tiny record.
- Pickers are small popovers, never full-screen native dropdowns.
- Motion is subtle (a hero cover lifts gently with a slight tilt). If you'd notice it straight away, it's too much.

## Brand

- Name **I ♥ Music**. Heart red `#f43f5e`, accent purple `#a78bfa`.
- "My listenography" is the name of your personal log.

## Practical constraints

- **No money.** No paid APIs, keys or hosting (Last.fm's API now needs a paid subscription, so it's out). GitHub Pages and free, keyless sources only
  (MusicBrainz, Cover Art Archive, Deezer/iTunes previews via JSONP; Deezer covers stand in when the Cover Art Archive
  takes over 1.5s on screen or has none, same artist and title only: `Preview.coverFor`, remembered in localStorage `coverFallback:v1`).
- Chart-building workflows run only by hand (workflow_dispatch), never on a schedule.
- Plain HTML/CSS/JS, no build step. **Bump the `?v=` cache tag in index.html (7 places) on every change.**

## Working routine

- Test with Playwright against `python3 -m http.server` on desktop (1280×900) and phone (iPhone 13)
  before pushing. Outside services are blocked in the dev sandbox, so mock them with `page.route`.
- Push straight to `main`: `git pull --rebase origin main && git push origin main`.
- **After every update, send the live link**: https://jakec116399-pixel.github.io/movie-review/
- Up to 3 subagents for separate changes, never more.

## How the code fits together

- `index.html` (shell, header, log dialog) · `js/api.js` (MusicBrainz, Cover Art Archive) ·
  `js/store.js` (your log) · `js/preview.js` (20s clips) · `js/charts.js` (decade/year charts,
  honours, album "In the charts") · `js/app.js` (router, pages, helpers) · `css/style.css` · `data/charts/` (built by workflows).
- Hash routes: `#/`, `#/charts/<decade|all>/<genre>`, `#/year/<y>/<filter>`, `#/album/<id>/<year>`,
  `#/artist/<id>`, `#/alltime`, `#/search/all/<q>`, `#/me`, `#/people`, `#/activity/<you|friends>`, `#/friends`.
- **Our own search and discography files** (build-charts.js `writeLookupFiles`, js/api.js `localSearch`/`localArtist`): every album in
  sources/metrics is published as `data/search/<first 3 letters of a word>.json` and `data/artists/<artist id's first 2 characters>.json`.
  Search and artist pages use them first (no MusicBrainz); MusicBrainz is asked only when they find nothing, on "Search all of
  MusicBrainz", and in the background to fill in an artist's EPs and details (a 503 there leaves the page as it is).
- Header waffle (app.js `waffle()`) links every section; add new sections to `WAFFLE_ITEMS`.
- DOM helper `h(tag, props, ...kids)` skips null kids, but `replaceChildren(null)` prints "null":
  pass `""` there.
- "Copy my hearts" (My listenography) copies `id | hearts | ★ | Title — Artist` lines for pasting into chat; they go into
  `sources/community/hearts.json` by hand, then re-rank with `--from-metrics`.
- Log: localStorage `listenography:v1`, `{ version: 2, albums: { id: entry } }`; entry has rating 1–5
  (or null = just "Listened"), `starred`, `favTracks[]`, `review`, `listenedOn`. `upgrade()` migrates v1 (scores out of 10).
- Previews: an album's preview song must be on its real MusicBrainz track list (first official release; `realSongs`), so a
  same-named compilation can't supply it ("Jailhouse Rock" for Elvis's "Elvis Presley"); if the list doesn't come in 2s (REAL_WAIT_MS), any match goes; the Deezer lookup runs alongside it, not after.
- Back/Forward return to the earlier scroll spot (per history entry, sessionStorage `scrollSpots:v1`); links open pages at the top.
- Previews: Deezer search via JSONP (iTunes as fallback). Album titles must match exactly or differ only by
  edition words, never a bare prefix (compilations crept in). When the exact searches miss, a fallback finds the album itself
  (Deezer album search, then Apple album search, whole title then main title) and accepts a reworded
  subtitle unless it sounds like a compilation, live album or soundtrack. Phones only allow sound that starts straight from a tap, so
  known clips play inside the click handler; unknown ones unlock the player with a silent clip first.

## Open threads

- **Activity + Friends**: your own activity is real (Store records an entry when you log, change hearts,
  favourite or write thoughts; quick edits fold into one; `data.activity`, latest 300). Friends, finding
  people and friends' activity go through `js/social.js`, which returns Promises and finds no one until
  accounts exist (`Social.live = false` shows "Opening soon"). Swap that file for Supabase calls when accounts come; pages stay.
- **Notes (shared reviews) + Top contributors** exist as look only ("Opening soon"), with no fake
  content. They need a free backend: **Supabase (free tier) is the choice**, to be set up later, not yet. Plan: hearts as
  upvotes, "Most loved" order, but 1 in 5 visits shuffled so the top note doesn't snowball;
  leaderboard by hearts received.
- Track ▶ previews and the album-match fix haven't been confirmed on a real iPhone yet.
