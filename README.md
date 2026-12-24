# I ♥ Music

A personal music log. Search for an artist to see their discography, log the albums you've listened to, give each one up to five hearts, and star your favourite albums and tracks.

Plain HTML, CSS and JavaScript — no build step, no accounts, no API keys.

## Features

- **Search** artists or albums (data from [MusicBrainz](https://musicbrainz.org), covers from [Cover Art Archive](https://coverartarchive.org))
- **Artist pages** with the full discography, a progress bar showing how many of their albums you've heard, and your average rating for them. Toggle between studio albums and everything (live, compilations, EPs…)
- **Log an album** with 1 to 5 hearts (or none), the date you listened, a favourite star, and your thoughts on it
- **Star favourite tracks** on any album page, and star favourite albums
- **Album pages** with cover, release date, tracklist and your rating/review
- **My listenography**: everything you've logged, with filter and sort (recent, highest/lowest rated, artist, year), plus album/artist counts and your average rating
- **Best albums by decade**: a scrolling timeline of the top album of every year, with covers. Filter by genre to follow how that genre developed, open any year's chart in release order (top 40 per year up to 1969, 60 in the 1970s, 80 in the 1980s, 100 from 1990), flip a card to read about the album's sound and influence, and click a cover to find the album on Spotify

Your log is stored in your browser's `localStorage`, so for now it stays on the device and browser you use (accounts come with production).

## Running it

Serve the folder with any static server:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` directly works too, except the decade charts, which need a server.)

To host it free, enable **GitHub Pages** in the repo settings (Settings → Pages → deploy from `main`, root folder).

## How the decade charts are made

MusicBrainz can't be asked "what were the top albums of 1964?" directly, so a GitHub Action
(`.github/workflows/build-charts.yml`) builds the charts and commits them to `data/charts/`, which
the site reads. **It has no schedule**: run it from the repo's **Actions** tab → *Build album charts*
→ **Run workflow** whenever you want fresh charts.

1. It downloads the latest MusicBrainz release-group data dump from data.metabrainz.org and keeps
   every studio album someone has tagged or rated (no live albums, compilations, soundtracks or
   Christmas albums).
2. [ListenBrainz](https://listenbrainz.org) says how many people listen to each one.
3. The strongest candidates of each year are looked up on [Wikidata](https://www.wikidata.org)
   (how many Wikipedias cover the album, awards and nominations, certifications and sales) and in
   their English Wikipedia article: critic scores from the "Professional ratings" box (AllMusic,
   Rolling Stone, Pitchfork, Christgau, Metacritic…) and the best-of lists and honours it mentions
   (Rolling Stone's 500 Greatest Albums, 1001 Albums You Must Hear, Grammy Hall of Fame, National
   Recording Registry…).
4. Each album gets a percentile (0–100) within its year in four parts: **critics** 40%, **popularity** 20%, and longevity + I ♥ Music sharing 40% by age
   (longevity 0% under 10 years old, then 10% at 10 years rising evenly to 20% for 1950; I ♥ Music the rest).
   In detail: **critics** (review
   scores, pulled toward a typical value when there are few), **popularity** 20% (chart peaks in
   eight big markets, each weighted by the square root of its share of world music sales) and
   **longevity** 20% (ListenBrainz listeners and long-term certified sales, averaged with
   the main best-of lists (Rolling Stone 500, NME 500, 1001 Albums, Time's All-TIME 100, Apple Music 100,
   Pitchfork's decade lists) as a full third part (Halls of Fame and the Registry are shown, not scored): only
   lists published 10+ years after release count, each worth 1/√(1 + rank ÷ years the list covers),
   unranked lists counting as their middle place, added up on a curve that flattens out; sales count less for albums under 18 years old and none under 3).
   **I ♥ Music** 10% is the average hearts listeners here give the album (`sources/community/hearts.json`).
   Missing figures count as unknown, not zero: an album with no hearts counts as average (50/100) for I ♥ Music, and hearts are softened as if every album already had 5 ratings of 2.5 hearts. **Awards** (Grammys, Mercury and every other
   award) don't count in the score: they only order albums within 2% of each other.  Percentiles are
   taken against everyone near the top of any dimension that year. One artist can take at most 2–3
   places per list. An album appears in every genre it belongs to. Compilations, live albums,
   soundtracks and Christmas albums are left out.

The numbers collected for each year's strongest albums are saved in `sources/metrics/`, so the
weighting can be changed and the charts re-ranked in seconds without downloading anything:
`node scripts/build-charts.js --from-metrics` (set `YEARS=1965,1975` to preview only those years).

Each run writes `reports/chart-build.md` with coverage numbers and the top of every year. To try
changes on a few years first, fill in **years** when you run the workflow (e.g. `1965,1985,2005`):
that writes `reports/chart-preview.md` and leaves the charts alone. The data format is described in
`docs/chart-data.md`.

### Album descriptions

The back of each card can show a short text from `data/descriptions/YYYY.json`. There is no
writer for these yet: the old *Describe albums* workflow used a paid API, so it was removed
(the site uses free sources only). Cards without a text simply have none.

## Publishing changes

`index.html` loads the CSS and JS with a version tag (`?v=20261212a`). Change it whenever those files
change, so browsers fetch the new code instead of a cached copy.

## Project structure

```
index.html      Page shell, search bar, log dialog
css/style.css   Styles
js/api.js       MusicBrainz / Cover Art Archive client (rate-limited to ~1 req/sec, cached)
js/store.js     Your log in localStorage
js/charts.js    Decade timeline, year charts and flip cards
js/app.js       Routing (#/search, #/artist, #/album, #/charts, #/year, #/alltime, #/me), pages, and the log dialog
scripts/        build-charts.js: MusicBrainz dump + ListenBrainz + Wikidata -> data/charts/
docs/           chart-data.md: the chart and description file formats
reports/        Coverage report from the last chart build
.github/        GitHub Actions that rebuild the charts and fetch Wikipedia articles when run
```

## Ideas for later

- Accounts and a shared database (e.g. Supabase) so the log syncs across devices and friends can see each other's ratings
- Listening stats over time
