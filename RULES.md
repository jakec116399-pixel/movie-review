# I ♥ Music: the basic rules

A one-page reference of the rules for the site. They come from CLAUDE.md, README.md, docs/ and
the code itself. Where the docs and the code disagree, this file follows the code.

## 1. What the site is for

- **I love music, not I rate music.** The site is a friendly alternative to rating sites such as
  Letterboxd, RateYourMusic and Album of the Year. It's for appreciating music, not picking it apart.
- **Appreciation over judgement.** People can still have opinions (hearts, favourites, thoughts),
  but judging isn't the point. No snobbery, no gatekeeping.
- People come here to:
  - **appreciate** the albums they love and the ones they're just meeting;
  - **discover** new music, year by year and genre by genre;
  - **learn** where an album came from, its influence and how it fits its time;
  - **catalogue** what they've listened to, as a personal record.
- **Charts are a way in**: a guided crate-dig, not a league table.
- **Genre release order shows the genre's best first**: a year page with a genre picked, in release order, shows its
  top 30, 20, 15 or 10 (by how many albums with 5+ reviews the genre has in an average year since 1960: 60+, 20+, 10+,
  fewer; build-charts.js `timeline.releaseTop`), with "Show all" for the rest. Ranking order and all genres show the full list.
- **Learning is part of loving.** About panels and honours should spark curiosity, not show off.

## 2. Copy and tone

- Copy celebrates albums. No "overrated", no snark.
- **Show, don't tell.** No instructions on the page: no "Try it", "How it works", "Step 1",
  "Click here", and no explainer lines under charts. (The one exception is the **About page**, `#/about`, linked from the
  waffle menu and footer: the site's message, a plain-words overview of what a score combines, and where
  the site is going. No formulas there either.) (A button on a wall doesn't say "push this
  button".) Demos are purely visual, with no captions.
- Fixed names:
  - **My listenography**: your personal log (header link, page title, waffle menu).
  - **Thoughts**: the few words you write about an album (log dialog and album page).
  - **Discover music**: the header popover of decades and years.

## 3. Design rules

- **Must not look AI-made** ("Claudy"): no emoji as icons, no generic coloured pills, no stock
  app look. It should feel like flicking through records in a shop: warm, crafted, original.
- Honours are set like small print on a record sleeve: spaced capitals, soft gold, thin rules.
- **Album covers are square.** No rounded corners on covers, ever.
- **Hearts are drawn, rounded SVGs** (the `heart()`/`hearts()` helpers in js/app.js), never the
  pointy ♥ character.
- **Logo** ("Midnight", assets/logo.svg): a black sleeve, white stacked "I / MU / SIC" in Bowlby
  One (drawn as paths), a red heart tilted right behind the letters, and a record half out of the
  sleeve. **The vinyl is always black**, with a purple dot and close thin and thick rings. The
  search bar sits beside the logo.
- **The record motif** comes back in the interface: a playing preview turns into a small spinning
  record (about 2 seconds a turn), and "Listened" is marked with a tiny record.
- **Pickers are small popovers**, never full-screen native dropdowns.
- **Motion is subtle** (for example a hero cover lifts gently with a slight tilt). If you'd notice
  it straight away, it's too much.
- **Brand colours:** heart red `#f43f5e`, accent purple `#a78bfa`. The name is written **I ♥ Music**.

## 4. Logging rules

- **Hearts, not scores.** 0.5 to 5 hearts in half-heart steps (the left half of a heart gives a
  half). Never a score out of 10. Hearts are optional: an album with no hearts is simply
  "Listened". Tapping your current rating clears it; arrow keys move half a heart at a time.
- **Favourite album:** a star. Starring an album you haven't logged logs it as listened.
- **Favourite tracks:** any track on an album page can be starred.
- **Thoughts:** optional free text on what the album meant to you.
- **The logged date is the date of logging.** There is no date picker: the first time you save an
  album it records today's date, and later edits keep that date. It shows as "Logged <date>".
- Old logs that used scores out of 10 are converted to hearts automatically (9/10 becomes 5).
- The log lives in your browser (localStorage) until accounts exist. It can be exported and imported
  as a file; when the same album is in both, the newer edit wins.
- **Activity entries** are recorded when you first log an album, change its hearts, favourite it,
  or write thoughts. Changes to the same album **within 10 minutes fold into one entry** ("logged
  it, then added thoughts" shows as one thing). Only the latest 300 entries are kept. Removing an
  album from the log also removes its activity.

## 5. Chart ranking rules (scripts/build-charts.js)

**One score for every chart.** Each album gets a score from 0 to 100, and the same score orders the
year charts, their genre lists and the all-time chart, so two albums are in the same order on every page
(build-charts.js `scoreAlbum`). Longevity, critics, chart peaks and sales are percentiles against one pool, every album
10+ years old with 5+ reviews (about 9,800), not within the year, so the top of a thin year gets no lift.

- **Weights:** best-of lists 40%, critics 30%, chart peaks 15%, certified sales 5%, I ♥ Music 10%.
  - **Longevity fades in with age** (RAMP_START 5, RAMP_END 15): up to 5 years old an album is scored
    on critics 45%, chart peaks 30%, sales 15%, I ♥ Music 10% (no Longevity bar on its page); from 15 years
    on the full weights above; in between every weight moves evenly (10 years old: lists 20%);
  - **no certifications found** means unknown, not zero: chart peaks take sales' share.
- **Album page bars:** Longevity (best-of lists), Critics, Popularity (chart peaks and sales as one bar, weighted as the
  score weighs them at the album's age; chart peaks alone without certifications) and I ♥ Music. **Recognition** (honours and best-of
  lists) is a section to read below them, not a score.
- **I ♥ Music** is the average hearts this site's listeners give an album (`sources/community/hearts.json`,
  filled by hand until accounts exist). Hearts are softened: every album counts as if it
  already had 5 ratings of 2.5 hearts besides the real ones (HEART_PRIOR), so one listener's 4.5 gives
  about 57/100, not 90. An album nobody has rated counts as average (50/100), and its page says
  "No hearts yet (counted as average)"; pages show the real average hearts.
- **Critics:** review scores from Wikipedia's "Professional ratings" box, averaged, on a fixed
  as a **percentile**: the share of albums with 8+ reviews whose average is below this one's (8.2/10 ≈ 78),
  like chart peaks and sales, with no pull toward a typical score.
  **Fewer reviews, less weight** (Wikipedia's box is filled unevenly, so a short table mustn't punish
  an album): critics carry their full share from 8 reviews (CRITIC_FULL_AT) and 1/8 less per missing
  review (4 reviews = half). Albums 10+ years old give the rest to best-of lists, chart peaks and sales
  in proportion; younger ones count the rest as a typical critic score (the middle score of albums with
  8+ reviews, TYPICAL_CRITICS), so recent hits aren't handed the difference.
- **Chart peaks** (how the album did at the time): its peak chart position in eight big markets
  (US, Japan, UK, Germany, France, Canada, Australia, Netherlands). Each market counts by the
  square root of its share of world music sales, so the US counts most. A higher peak counts more
  (#1 = 1, #4 = half, #25 = a fifth). Genre and other side charts don't count.
- **ListenBrainz listener numbers are collected but not scored** (shown nowhere either).
- **Best-of lists** are 40% of the score (the Grammy Hall of Fame and National Recording Registry are shown
  under Honours but don't count):
  - only the **main lists** by default (Rolling Stone 500; NME's all-time lists of 1985, 2003 and 2013,
    counted as one; Colin Larkin's All Time Top 1000 Albums, editions 1994/1998/2000, counted but never shown
    (album pages show only Rolling Stone, Pitchfork and NME lists, NME's three as one entry: charts.js SHOWN_LIST; a list with several editions shows one line, the average place and the number of editions, "#57 · 3 editions"); The Guardian's 100 Best
    Albums Ever, 1997; Acclaimed Music's all-time top 375 (#307–310 not captured) and its 1980s, 1990s, 2000s and 2010s decade lists (2026, typed in
    by hand: `sources/lists/acclaimed-music*.json`, counted as one list "Acclaimed Music", an album on both
    averaged; any `sources/lists/*.json` is added the same way; a file's `weight` makes it count for less: Anthony Fantano's
    top albums of the 2010s, one critic's list, counts 0.25); 1001 Albums You Must Hear, Time's All-TIME 100, Apple Music 100, Pitchfork's
    decade lists); a setting
    (`LIST_SCOPE=all`) can include every list an article names;
  - **every list counts in full, whenever it was published:** hindsight comes from the album's age instead
    (Longevity's weight fades in from 5 to 15 years old);
  - Longevity is a **percentile among albums on at least one list** (most albums are on none, so against
    everyone a single list would already read about 97);
  - decade lists count against that decade only (a #7 of the 1970s is worth about #49 of all time). Pitchfork's
    decade lists use their real editions (1960s 2017, 1970s 2004, 1980s 2002/2018, 1990s 1999/2003/2022,
    2000s 2009, 2010s 2019): each edition the article names counts (averaged as one list), else the latest
    edition; a year that isn't an edition (the album's own release year) moves to the edition before it, else
    the first; a list not out yet (2020s) doesn't count; "…Decade So Far" (2014) is an edition of the 2010s list;
  - **each list counts once**: several editions of one list (Rolling Stone's 2003, 2012 and 2020) are averaged
    into one entry, so no magazine counts more than any other;
  - Accolades tables: the publication column may be called Publication, Source, Publisher, Critic, Magazine,
    Organization, Outlet, Website, Work or Writer; any cell or header attribute (align=, data-sort-type=…) and
    wrappers like {{center|…}} or {{sort|…|…}} are stripped first;
  - a list named only in a sentence's footnote counts when the sentence names the publication and gives a
    place ("…and Pitchfork fourth", footnote "The 200 Best Albums of the 2010s"); other footnotes are ignored;
  - Rolling Stone 500 placings are read per edition (2003, 2012, 2020) from the article's text (and, as above,
    a footnote naming the list). A placing with no edition named counts only if the article dates none, and
    is filed under the first edition from the album's release on (2003, 2012 or 2020); Rolling Stone's 2023 update
    counts as its own edition only for albums released after 2020 (SOS, Renaissance), and for older albums repeats 2020;
    a number that belongs to another list in the same sentence ("number 1 on its 50 Greatest Pop-Punk
    Albums") doesn't count. Checked against 16 articles with known placings;
  - higher places count more: a placing is worth (1 + rank ÷ years the list covers) ^ −0.75 (LIST_STEEPNESS), so a
    Rolling Stone #1 is worth about 4.5 times a #450. 0.75 was chosen by testing how well the other lists predict
    Acclaimed Music's rankings (0.75–1 fitted best; 0.5–1.25 were within noise);
  - lists add up on a curve that flattens out (1 − e^(−points ÷ 1.5)), so one very high placing roughly matches
    three low ones;
  - an album on no list scores 0 for that part.
- **Awards only break near-ties.** Grammys, Mercury and every other award add no points. They only
  move an album above others scoring **within 0.3 points** (out of 100) of it that have fewer award points.
- **Year-end chart positions are collected but not scored** (only about 40% of articles have them).
- One artist can take at most 2–3 places per list (README). Compilations, live albums, soundtracks,
  Christmas albums and re-recordings ("Red (Taylor’s Version)") are left out. An album appears in every genre it belongs to, judged by the same top 3 genres its page shows
  (never a weaker 4th–6th tag). A genre gets its own list for a year only with at least 10 albums (MIN_GENRE_LIST).
- Chart sizes per year: 40 up to 1969, 60 in the 1970s, 80 in the 1980s, 100 from 1990.

- **An album with fewer than 3 critic reviews can't be a chart's #1** (build-charts.js `pick`): the best
  album with 3+ reviews goes first. It can still be anywhere else in the chart.
- **Reviews are critics, not averages:** sites that average other reviews (Metacritic, AnyDecentMusic?, Album of the
  Year, Rate Your Music, Best Ever Albums, Acclaimed Music) are never counted as a review (build-charts.js `AGGREGATOR`).
  Reviews mix ones from the year of release and later (reissue and guide reviews): the data doesn't date them.
- **Extra critics kept by hand** (`sources/critics/*.json`, build-charts.js `addFixedReviews`): The Needle Drop
  (Anthony Fantano's 0–10 scores, from melondy.com; words such as "CLASSIC" left out) counts as one review per album,
  **rescaled to the other critics** first (he averages 6.3 where they give the same albums 7.7, with twice the spread,
  so his 7 counts as about 8.0). It counts in the average and the review count but is never named on the site.

## 6. Social, accounts and placeholders

- **No fake content.** No made-up people, notes or contributors.
- Features that need accounts (friends, finding people, friends' activity, shared Thoughts/notes,
  Top contributors) are shown as look only, marked **"Opening soon"**. Searching for people finds
  no one yet.
- Your own activity is real and works now.
- All friend and people features go through js/social.js, the one file that will talk to a server.
  **Supabase (free tier) is the chosen backend, to be set up later, not yet.** When it comes, only
  that file changes; the pages stay.
- Plan for shared notes: hearts as upvotes, "Most loved" order but 1 in 5 visits shuffled so the top
  note doesn't snowball; a leaderboard by hearts received.

## 7. Practical constraints

- **No money:** no paid APIs, keys or hosting. Hosting is GitHub Pages.
- **Search and artist pages use the site's own files first** (`data/search`, `data/artists`, built from the catalogue
  by build-charts.js), so they load instantly and don't depend on MusicBrainz's one-request-a-second limit. MusicBrainz is
  only asked when they find nothing, when you press "Search all of MusicBrainz", and in the background to add an artist's
  EPs and details.
- **Free, keyless sources only:** MusicBrainz, Cover Art Archive, Deezer/iTunes previews (via
  JSONP), Deezer covers when the Cover Art Archive is slow (1.5 s on screen) or has none (same artist and title only), and for the charts ListenBrainz, Wikidata and Wikipedia. Last.fm is out (its API now
  needs a paid subscription).
- Plain HTML, CSS and JavaScript, with no build step.
- **Workflows run by hand only** (the "Run workflow" button in GitHub Actions), never on a schedule.
  This applies to both: Build album charts and Fetch Wikipedia articles.

## 8. Working routine

- **Bump the `?v=` cache tag in index.html on every change.** It appears in **7 places**, and all
  7 must match.
- **Test with Playwright** against `python3 -m http.server` on desktop (1280×900) and phone
  (iPhone 13) before pushing. Outside services are blocked in the dev sandbox, so mock them with
  `page.route`.
- **Push straight to `main`:** `git pull --rebase origin main && git push origin main`.
- **After every update, send the live link:** https://jakec116399-pixel.github.io/movie-review/
- Use up to 3 subagents for separate changes, never more.

## All time list

- `#/alltime`, built with the year charts into `data/charts/alltime.json` (build-charts.js `allTimeChart`, `ALL_TIME`).
- Pool: albums **10+ years old** with **5+ critic reviews** that appear in a year's chart (about 9,800).
- Ordered by the same score as the year charts (section 5), with the same awards tiebreak, so it never
  disagrees with a year chart about two albums' order.
- Top **100**. An album in it shows "#N of all time" beside its year rank on its page; Discover links to the list.
