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
- **Best albums by decade**: a scrolling timeline of the top album of every year, with covers. Filter by genre, open any year's top 10 in release order, and click a cover to find the album on Spotify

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

1. It downloads the latest MusicBrainz release-group data dump from data.metabrainz.org.
2. **1960s (listening method):** every studio album is scored by how many people
   play it on [ListenBrainz](https://listenbrainz.org) (log scale), plus a bonus for replays (plays per
   listener), nudged up or down by critic scores from Wikidata or MusicBrainz ratings where they
   exist. Albums need 10+ listeners; Christmas albums are left out.
3. **Other years (community method, for now):** MusicBrainz community ratings,
   needing 6+ votes and a genre tag, ranked by a weighted average.

The listening method is set by `LISTEN_YEARS` in `scripts/build-charts.js` (default `1960-1969`);
widen it to move more decades over.

## Publishing changes

`index.html` loads the CSS and JS with a version tag (`?v=20261211b`). Change it whenever those files
change, so browsers fetch the new code instead of a cached copy.

## Project structure

```
index.html      Page shell, search bar, log dialog
css/style.css   Styles
js/api.js       MusicBrainz / Cover Art Archive client (rate-limited to ~1 req/sec, cached)
js/store.js     Your log in localStorage, plus export/import
js/charts.js    Decade timeline and year top-10 pages
js/app.js       Routing (#/search, #/artist, #/album, #/charts, #/year, #/me), pages, and the log dialog
scripts/        build-charts.js: turns a MusicBrainz dump + ListenBrainz + Wikidata into data/charts/
.github/        GitHub Action that rebuilds the charts when run
```

## Ideas for later

- Accounts and a shared database (e.g. Supabase) so the log syncs across devices and friends can see each other's ratings
- Real play counts via Last.fm
- Listening stats over time
