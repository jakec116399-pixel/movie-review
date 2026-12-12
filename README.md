# Listenography

A personal music log. Search for an artist to see their discography, log the albums you've listened to, and rate each one out of 10.

Plain HTML, CSS and JavaScript — no build step, no accounts, no API keys.

## Features

- **Search** artists or albums (data from [MusicBrainz](https://musicbrainz.org), covers from [Cover Art Archive](https://coverartarchive.org))
- **Artist pages** with the full discography, a progress bar showing how many of their albums you've heard, and your average rating for them. Toggle between studio albums and everything (live, compilations, EPs…)
- **Log an album** with a rating from 1–10 (or no rating), the date you listened, and an optional review
- **Album pages** with cover, release date, tracklist and your rating/review
- **My listenography**: everything you've logged, with filter and sort (recent, highest/lowest rated, artist, year), plus album/artist counts and your average rating
- **Export / Import** your log as a JSON file
- **Best albums by decade**: a scrolling timeline of the top album of every year, with covers. Filter by genre to follow how that genre developed, open any year's chart in release order (top 40 per year up to 1969, 60 in the 1970s, 80 in the 1980s, 100 from 1990), flip a card to read about the album's sound and influence, and click a cover to find the album on Spotify

Your log is stored in your browser's `localStorage`, so it stays on the device and browser you use. Export it now and then as a backup.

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
3. The strongest candidates of each year are looked up on [Wikidata](https://www.wikidata.org):
   how many Wikipedias cover the album, awards and nominations (Grammys, Mercury Prize…), the
   National Recording Registry and Grammy Hall of Fame, best-of lists (Rolling Stone 500, 1001
   Albums…), certifications and sales, and critic review scores.
4. Each signal becomes a percentile within the year and they are combined into a 0–100 score:
   listeners 30%, Wikipedia coverage 25%, honours 17%, critics 13%, MusicBrainz ratings 10%,
   sales 5%. One artist can take at most 2–3 places per list. An album appears in every genre it
   belongs to.

Each run writes `reports/chart-build.md` with coverage numbers and the top of every year. To try
changes on a few years first, fill in **years** when you run the workflow (e.g. `1965,1985,2005`):
that writes `reports/chart-preview.md` and leaves the charts alone. The data format is described in
`docs/chart-data.md`.

### Album descriptions

The text on the back of each card comes from a second workflow, *Describe albums*
(`.github/workflows/describe-albums.yml`), also run by hand. It sends each charted album's English
Wikipedia article to Claude, which writes 2–3 sentences on the album's sound and influence using
only that article. Results go to `data/descriptions/YYYY.json`. Albums that already have a text are
skipped, so you can run it a decade at a time. It needs an Anthropic API key saved as a repository
secret named `ANTHROPIC_API_KEY` (Settings → Secrets and variables → Actions).

## Publishing changes

`index.html` loads the CSS and JS with a version tag (`?v=20261212a`). Change it whenever those files
change, so browsers fetch the new code instead of a cached copy.

## Project structure

```
index.html      Page shell, search bar, log dialog
css/style.css   Styles
js/api.js       MusicBrainz / Cover Art Archive client (rate-limited to ~1 req/sec, cached)
js/store.js     Your log in localStorage, plus export/import
js/charts.js    Decade timeline, year charts and flip cards
js/app.js       Routing (#/search, #/artist, #/album, #/charts, #/year, #/me), pages, and the log dialog
scripts/        build-charts.js: MusicBrainz dump + ListenBrainz + Wikidata -> data/charts/
                describe-albums.js: Wikipedia + Claude -> data/descriptions/
docs/           chart-data.md: the chart and description file formats
reports/        Coverage report from the last chart build
.github/        GitHub Actions that rebuild the charts and write descriptions when run
```

## Ideas for later

- Accounts and a shared database (e.g. Supabase) so the log syncs across devices and friends can see each other's ratings
- Real play counts via Last.fm
- Listening stats over time
